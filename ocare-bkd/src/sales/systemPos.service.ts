import { HttpService } from '@nestjs/axios';
import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CreateSystemSaleDto } from 'src/dto/systemSale.dto';
import { PrismaService } from 'src/prisma/prisma.service';
import { collectPayment } from 'src/utils/payments/collectPayment';
import { randomUUID } from 'crypto';
import { methodLabel, Tender } from 'src/megapos/tenders';
import { packPrices, roundQty } from 'src/megapos/packs';

/** Set only by the POS mobile-money flow, after the customer has approved and Marz confirmed. */
export interface PaidMomo {
  paymentId: string;
  amount: number;
  serviceCharge: number;
  phone: string;
  reference: string;
}

export interface SaveSaleOptions {
  /** Check everything (stock, prices, tenders) and return the totals without saving. */
  dryRun?: boolean;
  momo?: PaidMomo;
}

export interface CollectionResponse {
  status: string;
  message: string;

  data: {
    transaction: {
      uuid: string;
      reference: string;
      status: string;
      provider_reference: string;
    };

    collection: {
      amount: {
        total?: number;
        currency?: string;
      };

      provider: string;
      phone_number: string;
      mode: string;
    };

    timeline: {
      initiated_at: string;
      estimated_settlement: string;
    };

    metadata: {
      response_timestamp: string;
      sandbox_mode: boolean;
    };
  };
}
@Injectable()
export class SystemPosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
  ) {}

  private async initiateMobileMoneyCollection(
    total: number,
    phoneNumber: string,
  ) {
    const paymentResult: CollectionResponse = await collectPayment(
      this.httpService,
      this.configService,
      {
        amount: total,
        phone_number: phoneNumber,
        country: 'UG',
        description: 'POS Sale Payment',
      },
    );

    return paymentResult;
  }

  /**
   * Turns the optional sale date into a real Date.
   * "YYYY-MM-DD" keeps the current Kampala time of day on that date, so past sales still sort naturally.
   * Future dates are refused; null means "now".
   */
  private resolveSaleDate(raw?: string | null): Date | null {
    if (!raw) return null;
    let date: Date;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
    if (m) {
      const now = new Date(Date.now() + 3 * 3600 * 1000); // Kampala wall clock
      date = new Date(
        Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), now.getUTCHours() - 3, now.getUTCMinutes(), now.getUTCSeconds()),
      );
    } else {
      date = new Date(raw);
    }
    if (Number.isNaN(date.getTime())) throw new BadRequestException('The sale date is not valid.');
    if (date.getTime() > Date.now() + 5 * 60 * 1000) throw new BadRequestException('The sale date cannot be in the future.');
    if (date.getTime() < Date.now() - 2 * 365 * 24 * 3600 * 1000)
      throw new BadRequestException('The sale date is too far in the past.');
    // Today's date → just use "now"
    return Math.abs(date.getTime() - Date.now()) < 60 * 1000 ? null : date;
  }

  /** Line discounts (UGX) and a whole-sale discount (%), applied after line discounts. */
  private applyDiscounts(processedItems: any[], discountPercent?: number) {
    let subtotal = 0;
    for (const item of processedItems) {
      const gross = item.gross ?? item.unitPrice * item.quantity;
      const lineDiscount = Math.min(Math.max(Number(item.discount) || 0, 0), gross);
      item.lineDiscount = lineDiscount;
      item.lineTotal = gross - lineDiscount;
      subtotal += item.lineTotal;
    }
    const pct = Number(discountPercent) || 0;
    if (pct < 0 || pct > 100) throw new BadRequestException('Discount must be between 0% and 100%.');
    const discount = Math.round((subtotal * pct) / 100);
    return { subtotal, discount, total: subtotal - discount };
  }

  /** A sale already recorded with this till id (offline sync or a retried request). */
  private async alreadyRecorded(offlineRef?: string) {
    if (!offlineRef) return null;
    const sale = await this.prisma.shopSale.findUnique({ where: { offlineRef } });
    return sale ? { status: 200, message: 'Sale already recorded.', data: sale, duplicate: true } : null;
  }

  /**
   * Works out the tenders for a sale and checks they add up.
   * Mobile money is only accepted when it has actually been paid (opts.momo).
   */
  private resolveTenders(dto: CreateSystemSaleDto, total: number, opts: SaveSaleOptions): { tenders: Tender[]; change: number } {
    const raw = dto.payments?.length
      ? dto.payments
      : [{ method: dto.paymentMethod === 'momo' || dto.paymentMethod === 'mtn' || dto.paymentMethod === 'airtel' ? 'momo' : dto.paymentMethod === 'card' || dto.paymentMethod === 'visa' ? 'card' : 'cash', amount: total } as any];
    if (raw.length > 4) throw new BadRequestException('Use at most 4 payments on one sale.');
    // One cash/card payment always covers the whole sale (prices may have changed since the till loaded them)
    if (raw.length === 1 && raw[0].method !== 'momo') raw[0] = { ...raw[0], amount: total };
    let change = 0;
    let paid = 0;
    const tenders: Tender[] = raw.map((t: any): Tender => {
      const amount = Math.round(Number(t.amount) || 0);
      if (amount <= 0) throw new BadRequestException('Each payment must be more than zero.');
      paid += amount;
      if (t.method === 'cash') {
        const tendered = t.tendered != null ? Math.round(Number(t.tendered)) : amount;
        if (tendered < amount) throw new BadRequestException(`Cash received (${tendered.toLocaleString()}) is less than the cash part (${amount.toLocaleString()}).`);
        change += tendered - amount;
        return { method: 'cash', amount, tendered, change: tendered - amount };
      }
      if (t.method === 'momo') {
        if (!opts.momo && !opts.dryRun) throw new BadRequestException('Mobile money must be paid through the till (Send request to phone).');
        return { method: 'momo', amount, phone: opts.momo?.phone || t.phone, reference: opts.momo?.reference };
      }
      if (t.method === 'card') return { method: 'card', amount, reference: t.reference?.toString().slice(0, 64) };
      throw new BadRequestException('Unknown payment method.');
    });
    if (Math.abs(paid - total) > 1) {
      throw new BadRequestException(`Payments (${paid.toLocaleString()}) don't match the total (${total.toLocaleString()}).`);
    }
    const momo = tenders.filter((t) => t.method === 'momo');
    if (momo.length > 1) throw new BadRequestException('Only one mobile-money payment per sale.');
    if (opts.momo && (momo.length !== 1 || Math.abs(momo[0].amount - opts.momo.amount) > 1)) {
      throw new BadRequestException('The mobile-money amount changed after payment.');
    }
    return { tenders, change };
  }

  /** The shift this sale belongs to. Required when the pharmacy turned on "cashiers must open a shift". */
  private async resolveShift(dto: CreateSystemSaleDto) {
    if (dto.shiftId) {
      const shift = await this.prisma.cashShift.findUnique({ where: { id: dto.shiftId } });
      if (shift && shift.storeId === dto.storeId) {
        // Offline sales sync later, when the shift may already be closed — still file them under it.
        if (shift.status === 'OPEN' || dto.offlineRef) return shift.id;
      }
    }
    const open = await this.prisma.cashShift.findFirst({
      where: { cashierId: dto.soldBy, storeId: dto.storeId, status: 'OPEN' },
      orderBy: { openedAt: 'desc' },
      select: { id: true },
    });
    if (open) return open.id;
    if (!dto.offlineRef) {
      const company = await this.prisma.company.findFirst({ select: { requireShift: true } });
      if (company?.requireShift) throw new BadRequestException('Open a shift (count your float) before selling.');
    }
    return null;
  }

  async saveSale(dto: CreateSystemSaleDto, opts: SaveSaleOptions = {}) {
    const allowed = ['cash', 'pesapal', 'momo', 'card', 'split', 'mtn', 'airtel', 'visa'];
    if (!allowed.includes(String(dto.paymentMethod || 'cash'))) {
      throw new BadRequestException('Unknown payment method.');
    }
    dto.offlineRef = dto.offlineRef?.trim().slice(0, 64) || undefined;
    const existing = await this.alreadyRecorded(dto.offlineRef);
    if (existing) return existing;

    /**
     * ----------------------------------------
     * HEADER VALIDATION
     * ----------------------------------------
     */

    const [store, employee, customer] = await Promise.all([
      this.prisma.store.findUnique({
        where: { id: dto.storeId },
      }),

      this.prisma.employee.findUnique({
        where: { id: dto.soldBy },
      }),

      dto.customerId
        ? this.prisma.client.findUnique({
            where: { id: dto.customerId },
          })
        : Promise.resolve(null),
    ]);

    if (!store) throw new BadRequestException('Store not found.');

    if (!employee) throw new BadRequestException('Employee not found.');

    if (dto.customerId && !customer)
      throw new BadRequestException('Customer not found.');

    /**
     * ----------------------------------------
     * LOAD EVERYTHING ONCE
     * ----------------------------------------
     */

    const batchIds = dto.items.map((x) => x.batchId);

    const itemIds = dto.items.map((x) => x.itemId);

    const unitIds = dto.items.map((x) => x.unitId);

    const packIds = dto.items.map((x: any) => x.packId).filter(Boolean);
    const packs = packIds.length ? await this.prisma.itemPack.findMany({ where: { id: { in: packIds } } }) : [];
    const packMap = new Map(packs.map((p: any) => [p.id, p]));

    const [batches, batchInventories, productInventories] = await Promise.all([
      this.prisma.batch.findMany({
        where: {
          id: {
            in: batchIds,
          },
        },
      }),

      this.prisma.batchInventory.findMany({
        where: {
          batchId: {
            in: batchIds,
          },
          storeId: dto.storeId,
        },
      }),

      this.prisma.productInventory.findMany({
        where: {
          storeId: dto.storeId,
          itemId: {
            in: itemIds,
          },
          unitId: {
            in: unitIds,
          },
        },
      }),
    ]);

    /**
     * ----------------------------------------
     * BUILD LOOKUPS
     * ----------------------------------------
     */

    const batchMap = new Map(batches.map((b) => [b.id, b]));

    const batchInventoryMap = new Map(
      batchInventories.map((b) => [b.batchId, b]),
    );

    const productInventoryMap = new Map(
      productInventories.map((p) => [`${p.itemId}_${p.unitId}`, p]),
    );

    /**
     * ----------------------------------------
     * VALIDATE + CALCULATE
     * ----------------------------------------
     */

    let subtotal = 0;

    const processedItems: any[] = [];

    for (const item of dto.items as any[]) {
      // Sold as a pack (strip / tablet / carton): convert to the base unit stock is counted in
      const pack: any = item.packId ? packMap.get(item.packId) : null;
      if (item.packId && (!pack || pack.itemId !== item.itemId)) throw new BadRequestException('That pack size no longer exists. Reload the till.');
      const packQty = pack ? Number(item.packQuantity ?? item.quantity) : null;
      if (pack) {
        if (!(packQty! > 0)) throw new BadRequestException('Quantity must be more than 0.');
        item.quantity = roundQty(packQty! * pack.factor);
      }
      const batch = batchMap.get(item.batchId);

      if (!batch)
        throw new BadRequestException(`Batch ${item.batchId} not found.`);

      if (batch.itemId !== item.itemId)
        throw new BadRequestException(
          'Batch does not belong to selected item.',
        );

      const batchInventory = batchInventoryMap.get(item.batchId);

      if (!batchInventory)
        throw new BadRequestException(`Batch ${batch.number} is not stocked.`);

      if (batchInventory.quantity < item.quantity - 1e-6)
        throw new BadRequestException(
          `${batch.number} has only ${roundQty(batchInventory.quantity)} remaining.`,
        );

      const productInventory = productInventoryMap.get(
        `${item.itemId}_${item.unitId}`,
      );

      if (!productInventory)
        throw new BadRequestException('Product inventory missing.');

      if (productInventory.qty < item.quantity - 1e-6)
        throw new BadRequestException('Overall inventory is insufficient.');

      let unitPrice =
        item.saleType === 'wholesale'
          ? Number(batch.wholesalePrice)
          : Number(batch.sellingPrice);
      let lineTotal = unitPrice * item.quantity;
      if (pack) {
        const prices = packPrices(pack, batch);
        const packPrice = item.saleType === 'wholesale' ? prices.whole : prices.sell;
        lineTotal = Math.round(packPrice * packQty!);
        item.gross = lineTotal;
        // Stored per base unit so totals and reports stay right
        unitPrice = Math.round((lineTotal / item.quantity) * 100) / 100;
        item.pack = { id: pack.id, name: pack.name, qty: packQty, price: packPrice };
      }

      subtotal += lineTotal;

      processedItems.push({
        ...item,
        batch,
        batchInventory,
        productInventory,
        unitPrice,
        lineTotal,
      });
    }

    const totals = this.applyDiscounts(processedItems, dto.discountPercent);
    subtotal = totals.subtotal;
    const saleDate = this.resolveSaleDate(dto.saleDate);

    /**
     * ----------------------------------------
     * SAVE EVERYTHING
     * ----------------------------------------
     */
    const { tenders, change } = this.resolveTenders(dto, totals.total, opts);
    const paymentLabel = methodLabel(tenders);

    // Prescription-only / controlled lines go into the register
    const rxItems = await this.prisma.item.findMany({
      where: { id: { in: itemIds }, OR: [{ requiresPrescription: true }, { controlled: true }] },
      select: { id: true, name: true, controlled: true },
    });

    const shiftId = await this.resolveShift(dto);

    if (opts.dryRun) {
      return {
        status: 200,
        message: 'ok',
        data: { subtotal, discount: totals.discount, total: totals.total, tenders, change, prescriptionItems: rxItems },
      };
    }

    const saleNumber = `SAL-${new Date().getFullYear()}-${randomUUID().slice(0, 8).toUpperCase()}`;

    try {
    return await this.prisma.$transaction(async (tx) => {
      const payment = await tx.salePayment.create({
        data: {
          cashierId: dto.soldBy,
          amount: totals.total,
          ...(saleDate ? { created_at: saleDate } : {}),
        },
      });

      const sale = await tx.shopSale.create({
        data: {
          saleNumber,

          offlineRef: dto.offlineRef,

          customerId: dto.customerId,

          storeId: dto.storeId,

          servedBy: dto.soldBy,

          paymentMethod: paymentLabel,

          payments: tenders as any,

          changeGiven: change,

          serviceCharge: opts.momo?.serviceCharge || 0,

          shiftId,

          subtotal,

          discount: totals.discount,

          total: totals.total,

          notes: dto.notes?.trim() || null,

          status: 'SUCCESSFUL',

          salePaymentId: payment.id,

          ...(saleDate ? { createdAt: saleDate } : {}),
        },
      });

      if (opts.momo) {
        await tx.posMomoPayment.update({ where: { id: opts.momo.paymentId }, data: { saleId: sale.id } });
      }

      for (const item of processedItems) {
        await tx.saleItem.create({
          data: {
            saleId: sale.id,

            itemId: item.itemId,

            batchId: item.batchId,

            unitId: item.unitId,

            quantity: item.quantity,
            saleType: 'In_shop',

            mode: item.saleType === 'wholesale' ? 'Wholesale' : 'Retail',

            unitPrice: item.unitPrice,

            discount: item.lineDiscount,

            total: item.lineTotal,

            ...(item.pack ? { packId: item.pack.id, packName: item.pack.name, packQty: item.pack.qty } : {}),

            ...(saleDate ? { createdAt: saleDate } : {}),
          },
        });

        await tx.batchInventory.update({
          where: {
            id: item.batchInventory.id,
          },
          data: {
            quantity: {
              decrement: item.quantity,
            },
          },
        });

        await tx.productInventory.update({
          where: {
            id: item.productInventory.id,
          },
          data: {
            qty: {
              decrement: item.quantity,
            },
          },
        });

        // Selling tablets out of a box leaves fractions; clear rounding dust (0.0000000001)
        if (item.pack) {
          await tx.batchInventory.updateMany({ where: { id: item.batchInventory.id, quantity: { lt: 1e-6, gt: -1e-6 } }, data: { quantity: 0 } });
          await tx.productInventory.updateMany({ where: { id: item.productInventory.id, qty: { lt: 1e-6, gt: -1e-6 } }, data: { qty: 0 } });
        }
      }

      if (dto.draftId) {
        await tx.draftSale.updateMany({ where: { id: dto.draftId }, data: { isCompleted: true } });
      }

      let rxDispensingId: string | null = null;
      if (rxItems.length) {
        const rx: any = dto.rxRecord || {};
        const rxDate = rx.prescriptionDate && /^\d{4}-\d{2}-\d{2}/.test(rx.prescriptionDate) ? new Date(`${rx.prescriptionDate.slice(0, 10)}T12:00:00+03:00`) : null;
        const rxSet = new Map(rxItems.map((i) => [i.id, i]));
        const entry = await tx.rxDispensing.create({
          data: {
            saleId: sale.id,
            patientName: rx.patientName?.trim().slice(0, 120) || null,
            patientPhone: rx.patientPhone?.trim().slice(0, 30) || null,
            prescriber: rx.prescriber?.trim().slice(0, 120) || null,
            facility: rx.facility?.trim().slice(0, 160) || null,
            prescriptionDate: rxDate,
            skippedReason: rx.skippedReason?.trim().slice(0, 300) || (dto.rxRecord ? null : 'Not recorded at the till'),
            hasControlled: rxItems.some((i) => i.controlled),
            dispensedBy: employee.id,
            dispensedByName: `${employee.firstName ?? ''} ${employee.lastName ?? ''}`.trim(),
            items: {
              create: processedItems
                .filter((p) => rxSet.has(p.itemId))
                .map((p) => ({
                  itemId: p.itemId,
                  itemName: p.pack ? `${rxSet.get(p.itemId)!.name} (${p.pack.name})` : rxSet.get(p.itemId)!.name,
                  batchNumber: p.batch.number,
                  quantity: p.pack ? Number(p.pack.qty) : Number(p.quantity),
                  controlled: !!rxSet.get(p.itemId)!.controlled,
                })),
            },
          },
        });
        rxDispensingId = entry.id;
      }

      return {
        status: 200,
        message: 'Sale completed successfully.',
        data: { ...sale, rxDispensingId, change },
      };
    });
    } catch (err: any) {
      // Two copies of the same offline sale arrived at once: the other one won
      if (err?.code === 'P2002' && dto.offlineRef) {
        const existing = await this.alreadyRecorded(dto.offlineRef);
        if (existing) return existing;
      }
      throw err;
    }
  }

  async updateSale(saleId: string, dto: CreateSystemSaleDto) {
    if (!['cash', 'pesapal', 'card', 'split', 'momo'].includes(String(dto.paymentMethod || 'cash'))) {
      throw new BadRequestException('Unknown payment method.');
    }

    // Get existing sale with items
    const existingSale = await this.prisma.shopSale.findUnique({
      where: { id: saleId },
      include: {
        items: true,
      },
    });

    if (!existingSale) {
      throw new BadRequestException('Sale not found.');
    }

    /**
     * ----------------------------------------
     * HEADER VALIDATION
     * ----------------------------------------
     */

    const [store, employee, customer] = await Promise.all([
      this.prisma.store.findUnique({
        where: { id: dto.storeId },
      }),

      this.prisma.employee.findUnique({
        where: { id: dto.soldBy },
      }),

      dto.customerId
        ? this.prisma.client.findUnique({
            where: { id: dto.customerId },
          })
        : Promise.resolve(null),
    ]);

    if (!store) throw new BadRequestException('Store not found.');

    if (!employee) throw new BadRequestException('Employee not found.');

    if (dto.customerId && !customer)
      throw new BadRequestException('Customer not found.');

    /**
     * ----------------------------------------
     * LOAD EVERYTHING ONCE
     * ----------------------------------------
     */

    const oldBatchIds = existingSale.items.map((x) => x.batchId);
    const newBatchIds = dto.items.map((x) => x.batchId);
    const allBatchIds = [...new Set([...oldBatchIds, ...newBatchIds])];

    const oldItemIds = existingSale.items.map((x) => x.itemId);
    const newItemIds = dto.items.map((x) => x.itemId);
    const allItemIds = [...new Set([...oldItemIds, ...newItemIds])];

    const oldUnitIds = existingSale.items.map((x) => x.unitId);
    const newUnitIds = dto.items.map((x) => x.unitId);
    const allUnitIds = [...new Set([...oldUnitIds, ...newUnitIds])];

    const [batches, batchInventories, productInventories] = await Promise.all([
      this.prisma.batch.findMany({
        where: {
          id: {
            in: allBatchIds,
          },
        },
      }),

      this.prisma.batchInventory.findMany({
        where: {
          batchId: {
            in: allBatchIds,
          },
          storeId: existingSale.storeId,
        },
      }),

      this.prisma.productInventory.findMany({
        where: {
          storeId: existingSale.storeId,
          itemId: {
            in: allItemIds,
          },
          unitId: {
            in: allUnitIds,
          },
        },
      }),
    ]);

    /**
     * ----------------------------------------
     * BUILD LOOKUPS
     * ----------------------------------------
     */

    const batchMap = new Map(batches.map((b) => [b.id, b]));

    const batchInventoryMap = new Map(
      batchInventories.map((b) => [b.batchId, b]),
    );

    const productInventoryMap = new Map(
      productInventories.map((p) => [`${p.itemId}_${p.unitId}`, p]),
    );

    /**
     * ----------------------------------------
     * RESTORE OLD INVENTORY
     * ----------------------------------------
     */

    for (const saleItem of existingSale.items) {
      const batchInventory = batchInventoryMap.get(saleItem.batchId);
      if (batchInventory) {
        await this.prisma.batchInventory.update({
          where: { id: batchInventory.id },
          data: {
            quantity: {
              increment: saleItem.quantity,
            },
          },
        });
      }

      const productInventory = productInventoryMap.get(
        `${saleItem.itemId}_${saleItem.unitId}`,
      );
      if (productInventory) {
        await this.prisma.productInventory.update({
          where: { id: productInventory.id },
          data: {
            qty: {
              increment: saleItem.quantity,
            },
          },
        });
      }
    }

    /**
     * ----------------------------------------
     * VALIDATE + CALCULATE NEW ITEMS
     * ----------------------------------------
     */

    let subtotal = 0;

    const processedItems: any[] = [];

    for (const item of dto.items) {
      const batch = batchMap.get(item.batchId);

      if (!batch)
        throw new BadRequestException(`Batch ${item.batchId} not found.`);

      if (batch.itemId !== item.itemId)
        throw new BadRequestException(
          'Batch does not belong to selected item.',
        );

      const batchInventory = batchInventoryMap.get(item.batchId);

      if (!batchInventory)
        throw new BadRequestException(`Batch ${batch.number} is not stocked.`);

      // Stock was given back above, but these maps were read before that
      const heldInBatch = existingSale.items
        .filter((x) => x.batchId === item.batchId)
        .reduce((sum, x) => sum + Number(x.quantity), 0);
      if (batchInventory.quantity + heldInBatch < item.quantity)
        throw new BadRequestException(
          `${batch.number} has only ${batchInventory.quantity + heldInBatch} remaining.`,
        );

      const productInventory = productInventoryMap.get(
        `${item.itemId}_${item.unitId}`,
      );

      if (!productInventory)
        throw new BadRequestException('Product inventory missing.');

      const heldInProduct = existingSale.items
        .filter((x) => x.itemId === item.itemId && x.unitId === item.unitId)
        .reduce((sum, x) => sum + Number(x.quantity), 0);
      if (productInventory.qty + heldInProduct < item.quantity)
        throw new BadRequestException('Overall inventory is insufficient.');

      const unitPrice =
        item.saleType === 'wholesale'
          ? Number(batch.wholesalePrice)
          : Number(batch.sellingPrice);

      const lineTotal = unitPrice * item.quantity;

      subtotal += lineTotal;

      processedItems.push({
        ...item,
        batch,
        batchInventory,
        productInventory,
        unitPrice,
        lineTotal,
      });
    }

    const totals = this.applyDiscounts(processedItems, dto.discountPercent);
    subtotal = totals.subtotal;
    const saleDate = this.resolveSaleDate(dto.saleDate);

    /**
     * ----------------------------------------
     * UPDATE EVERYTHING
     * ----------------------------------------
     */

    return this.prisma.$transaction(async (tx) => {
      // Update payment
      if (existingSale.salePaymentId) {
        await tx.salePayment.update({
          where: { id: existingSale.salePaymentId },
          data: {
            cashierId: dto.soldBy,
            amount: totals.total,
          },
        });
      }

      // Delete old sale items
      await tx.saleItem.deleteMany({
        where: { saleId },
      });

      // Update sale
      const updatedSale = await tx.shopSale.update({
        where: { id: saleId },
        data: {
          customerId: dto.customerId,
          servedBy: dto.soldBy,
          // Split / mobile-money sales keep how they were paid
          paymentMethod: (existingSale as any).payments ? existingSale.paymentMethod : dto.paymentMethod,
          subtotal,
          discount: totals.discount,
          total: totals.total,
          ...(dto.notes !== undefined ? { notes: dto.notes?.trim() || null } : {}),
          ...(saleDate ? { createdAt: saleDate } : {}),
        },
      });

      // Create new sale items and update inventory
      for (const item of processedItems) {
        await tx.saleItem.create({
          data: {
            saleId: updatedSale.id,
            itemId: item.itemId,
            batchId: item.batchId,
            unitId: item.unitId,
            quantity: item.quantity,
            saleType: 'In_shop',
            mode: item.saleType === 'wholesale' ? 'Wholesale' : 'Retail',
            unitPrice: item.unitPrice,
            discount: item.lineDiscount,
            total: item.lineTotal,
            createdAt: saleDate ?? existingSale.createdAt,
          },
        });

        await tx.batchInventory.update({
          where: {
            id: item.batchInventory.id,
          },
          data: {
            quantity: {
              decrement: item.quantity,
            },
          },
        });

        await tx.productInventory.update({
          where: {
            id: item.productInventory.id,
          },
          data: {
            qty: {
              decrement: item.quantity,
            },
          },
        });
      }

      return {
        status: 200,
        message: 'Sale updated successfully.',
        data: updatedSale,
      };
    });
  }

  async deleteSale(saleId: string) {
    const existingSale = await this.prisma.shopSale.findUnique({
      where: { id: saleId },
      include: {
        items: true,
      },
    });

    if (!existingSale) {
      throw new BadRequestException('Sale not found.');
    }

    return this.prisma.$transaction(async (tx) => {
      // Restore inventory quantities for each sale item
      for (const saleItem of existingSale.items) {
        // Restore batch inventory
        const batchInventory = await tx.batchInventory.findFirst({
          where: {
            batchId: saleItem.batchId,
            storeId: existingSale.storeId,
          },
        });

        if (batchInventory) {
          await tx.batchInventory.update({
            where: { id: batchInventory.id },
            data: {
              quantity: {
                increment: saleItem.quantity,
              },
            },
          });
        }

        // Restore product inventory
        const productInventory = await tx.productInventory.findFirst({
          where: {
            storeId: existingSale.storeId,
            itemId: saleItem.itemId,
            unitId: saleItem.unitId,
          },
        });

        if (productInventory) {
          await tx.productInventory.update({
            where: { id: productInventory.id },
            data: {
              qty: {
                increment: saleItem.quantity,
              },
            },
          });
        }
      }

      // Delete the sale
      await tx.shopSale.delete({ where: { id: saleId } });

      return {
        status: 200,
        message: 'Sale deleted successfully.',
      };
    });
  }

  async findAll() {
    const sales = await this.prisma.shopSale.findMany({
      include: {
        customer: true,
        store: true,
        employee: true,
        items: {
          include: {
            batch: true,
            item: true,
            unit: true,
          },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return {
      status: 200,
      message: 'Sales retrieved successfully.',
      data: sales,
    };
  }

  async findOne(id: string) {
    const sale = await this.prisma.shopSale.findUnique({
      where: { id },
      include: {
        customer: true,
        store: true,
        employee: true,
        items: {
          include: {
            batch: true,
            item: true,
            unit: true,
          },
        },
      },
    });

    if (!sale) {
      throw new BadRequestException('Sale not found.');
    }

    return {
      status: 200,
      message: 'Sale retrieved successfully.',
      data: sale,
    };
  }
}
