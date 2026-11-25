import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { changeBatchStock, num } from './stock-helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */

const DAY = 86400_000;

/**
 * Near-expiry stock: what expires within N days, whether it will sell in time at the
 * current pace, a suggested clearance price, and returns to the supplier.
 */
@Injectable()
export class ExpiryService {
  constructor(private readonly prisma: PrismaService) {}

  /** Suggested discount for stock that won't sell in time. */
  private suggest(daysLeft: number, excess: number, qty: number, selling: number, buying: number) {
    if (daysLeft <= 0) return { action: 'REMOVE' as const, discount: 0, price: null, note: 'Expired — take it off the shelf and return it or record it as destroyed.' };
    if (excess <= 0) return { action: 'OK' as const, discount: 0, price: null, note: 'Will sell before it expires at the current pace.' };
    const share = qty ? excess / qty : 1; // how much of it is left over
    let discount = daysLeft <= 30 ? 30 : daysLeft <= 60 ? 20 : 10;
    if (share > 0.75) discount += 10;
    discount = Math.min(discount, 50);
    // Don't go below cost unless it's about to expire anyway
    const floor = daysLeft <= 14 ? buying * 0.8 : buying;
    let price = Math.round((selling * (100 - discount)) / 100 / 50) * 50 || Math.round(selling * (100 - discount)) / 100;
    if (buying > 0 && price < floor) price = Math.ceil(floor / 50) * 50;
    const realDiscount = selling ? Math.round((1 - price / selling) * 100) : 0;
    const returnIt = daysLeft <= 60 && share > 0.5;
    return {
      action: returnIt ? ('RETURN' as const) : ('DISCOUNT' as const),
      discount: Math.max(0, realDiscount),
      price: price < selling ? price : null,
      note: returnIt
        ? `About ${Math.round(excess)} won't sell in time even with a discount — ask the supplier to take it back.`
        : `About ${Math.round(excess)} won't sell in time at the current pace.`,
    };
  }

  async list(q: { days?: number; storeId?: string; includeExpired?: string }) {
    const days = Math.min(365, Math.max(7, Number(q.days) || 90));
    const until = new Date(Date.now() + days * DAY);
    const includeExpired = q.includeExpired !== 'false';
    const rows: any[] = await this.prisma.batchInventory.findMany({
      where: {
        quantity: { gt: 0 },
        ...(q.storeId ? { storeId: q.storeId } : {}),
        batch: { expiryDate: includeExpired ? { lte: until } : { gte: new Date(), lte: until } },
      },
      select: {
        quantity: true,
        storeId: true,
        store: { select: { name: true } },
        batch: {
          select: {
            id: true,
            number: true,
            expiryDate: true,
            buyingPrice: true,
            sellingPrice: true,
            preClearancePrice: true,
            clearanceSetAt: true,
            item: { select: { id: true, name: true, sku: true } },
          },
        },
      },
      orderBy: { batch: { expiryDate: 'asc' } },
      take: 1000,
    });

    // Selling pace: units sold per day over the last 60 days, per item and store
    const itemIds = [...new Set(rows.map((r) => r.batch.item.id))];
    const sales = itemIds.length
      ? await this.prisma.saleItem.findMany({
          where: { itemId: { in: itemIds }, createdAt: { gte: new Date(Date.now() - 60 * DAY) }, sale: { status: { notIn: ['CANCELLED', 'FAILED'] } } },
          select: { itemId: true, quantity: true, sale: { select: { storeId: true } } },
        })
      : [];
    const pace = new Map<string, number>();
    for (const s of sales as any[]) {
      const k = `${s.itemId}|${s.sale.storeId}`;
      pace.set(k, (pace.get(k) || 0) + num(s.quantity) / 60);
    }

    // Supplier the batch came from (last purchase of it)
    const batchIds = [...new Set(rows.map((r) => r.batch.id))];
    const purchases = batchIds.length
      ? await this.prisma.purchaseItem.findMany({
          where: { batchId: { in: batchIds } },
          select: { batchId: true, createdAt: true, purchase: { select: { supplier: { select: { id: true, businessName: true, firstName: true, lastName: true } } } } },
          orderBy: { createdAt: 'desc' },
        })
      : [];
    const supplierOf = new Map<string, any>();
    for (const p of purchases as any[]) if (!supplierOf.has(p.batchId)) supplierOf.set(p.batchId, p.purchase?.supplier || null);

    // Batches already on an open return
    const onReturn = batchIds.length
      ? await this.prisma.supplierReturnItem.findMany({ where: { batchId: { in: batchIds }, ret: { status: 'DRAFT' } }, select: { batchId: true, quantity: true, ret: { select: { number: true, storeId: true } } } })
      : [];
    const draftQty = new Map<string, { qty: number; number: string }>();
    for (const r of onReturn as any[]) draftQty.set(`${r.batchId}|${r.ret.storeId}`, { qty: num(r.quantity), number: r.ret.number });

    const now = Date.now();
    const list = rows.map((r) => {
      const b = r.batch;
      const daysLeft = Math.ceil((new Date(b.expiryDate).getTime() - now) / DAY);
      const perDay = pace.get(`${b.item.id}|${r.storeId}`) || 0;
      const willSell = perDay * Math.max(0, daysLeft);
      const qty = num(r.quantity);
      const excess = Math.max(0, qty - willSell);
      const selling = num(b.preClearancePrice) || num(b.sellingPrice);
      const buying = num(b.buyingPrice);
      const s = this.suggest(daysLeft, excess, qty, selling, buying);
      const sup = supplierOf.get(b.id);
      return {
        batchId: b.id,
        batchNumber: b.number,
        itemId: b.item.id,
        itemName: b.item.name,
        sku: b.item.sku,
        storeId: r.storeId,
        storeName: r.store.name,
        expiryDate: b.expiryDate,
        daysLeft,
        qty,
        valueAtCost: Math.round(qty * buying),
        buyingPrice: buying,
        sellingPrice: num(b.sellingPrice),
        normalPrice: selling,
        onClearance: !!b.preClearancePrice,
        soldPerDay: Math.round(perDay * 100) / 100,
        willSell: Math.round(willSell),
        excess: Math.round(excess),
        suggestion: s,
        supplier: sup ? { id: sup.id, name: sup.businessName || `${sup.firstName || ''} ${sup.lastName || ''}`.trim() } : null,
        onDraftReturn: draftQty.get(`${b.id}|${r.storeId}`) || null,
      };
    });

    const sum = (f: (x: any) => boolean) => list.filter(f).reduce((a, x) => a + x.valueAtCost, 0);
    return {
      status: 200,
      message: 'ok',
      data: {
        days,
        rows: list,
        totals: {
          batches: list.length,
          expired: list.filter((x) => x.daysLeft <= 0).length,
          valueExpired: sum((x) => x.daysLeft <= 0),
          value30: sum((x) => x.daysLeft > 0 && x.daysLeft <= 30),
          value90: sum((x) => x.daysLeft > 0),
          atRisk: sum((x) => x.excess > 0),
        },
      },
    };
  }

  /** Puts a batch on a clearance price (remembers the normal price). */
  async setClearance(batchId: string, price: number) {
    const b = await this.prisma.batch.findUnique({ where: { id: batchId } });
    if (!b) throw new NotFoundException('Batch not found.');
    const p = Math.round(num(price));
    const normal = num(b.preClearancePrice) || num(b.sellingPrice);
    if (!p || p <= 0) throw new BadRequestException('Enter the clearance price.');
    if (p >= normal) throw new BadRequestException(`The clearance price must be below the normal price (UGX ${normal.toLocaleString()}).`);
    const updated = await this.prisma.batch.update({
      where: { id: batchId },
      data: { preClearancePrice: b.preClearancePrice ?? b.sellingPrice, sellingPrice: p, clearanceSetAt: new Date() },
      include: { item: { select: { name: true } } },
    });
    return { status: 200, data: updated, message: `${updated.item.name} (batch ${updated.number}) now sells at UGX ${p.toLocaleString()}.` };
  }

  async clearClearance(batchId: string) {
    const b = await this.prisma.batch.findUnique({ where: { id: batchId } });
    if (!b) throw new NotFoundException('Batch not found.');
    if (!b.preClearancePrice) return { status: 200, data: b, message: 'Not on clearance.' };
    const updated = await this.prisma.batch.update({ where: { id: batchId }, data: { sellingPrice: b.preClearancePrice, preClearancePrice: null, clearanceSetAt: null } });
    return { status: 200, data: updated, message: 'Normal price restored.' };
  }

  // ───────────── supplier returns ─────────────

  async listReturns(q: { status?: string }) {
    const rows = await this.prisma.supplierReturn.findMany({
      where: q.status ? { status: q.status as any } : {},
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { items: { include: { batch: { select: { number: true, expiryDate: true, item: { select: { name: true } } } } } } },
    });
    const supplierIds = [...new Set(rows.map((r: any) => r.supplierId).filter(Boolean))] as string[];
    const storeIds = [...new Set(rows.map((r: any) => r.storeId))];
    const [sups, stores] = await Promise.all([
      supplierIds.length ? this.prisma.supplier.findMany({ where: { id: { in: supplierIds } }, select: { id: true, businessName: true, firstName: true, lastName: true, contact: true } }) : [],
      this.prisma.store.findMany({ where: { id: { in: storeIds } }, select: { id: true, name: true } }),
    ]);
    const supName = new Map<string, { name: string; contact: string }>((sups as any[]).map((s: any) => [s.id, { name: s.businessName || `${s.firstName || ''} ${s.lastName || ''}`.trim(), contact: s.contact }] as [string, { name: string; contact: string }]));
    const storeName = new Map(stores.map((s: any) => [s.id, s.name]));
    return {
      status: 200,
      message: 'ok',
      data: rows.map((r: any) => ({ ...r, supplier: r.supplierId ? supName.get(r.supplierId) || null : null, storeName: storeName.get(r.storeId) || '' })),
    };
  }

  async createReturn(dto: { supplierId?: string; storeId: string; reason?: string; notes?: string; items: { batchId: string; quantity: number }[] }, staffId?: string) {
    if (!dto.storeId) throw new BadRequestException('Choose the store the stock is in.');
    const items = (dto.items || []).filter((i) => i.batchId && num(i.quantity) > 0);
    if (!items.length) throw new BadRequestException('Add at least one batch to return.');
    const batches = await this.prisma.batch.findMany({
      where: { id: { in: items.map((i) => i.batchId) } },
      include: { batchInventories: { where: { storeId: dto.storeId } }, item: { select: { name: true } } },
    });
    const byId = new Map(batches.map((b: any) => [b.id, b]));
    let total = 0;
    for (const i of items) {
      const b: any = byId.get(i.batchId);
      if (!b) throw new NotFoundException('A batch was not found.');
      const have = num(b.batchInventories[0]?.quantity);
      if (num(i.quantity) > have) throw new BadRequestException(`Only ${have} of ${b.item.name} (batch ${b.number}) in this store.`);
      total += num(i.quantity) * num(b.buyingPrice);
    }
    const count = await this.prisma.supplierReturn.count();
    const number = `RTN-${new Date().getFullYear()}-${String(count + 1).padStart(4, '0')}`;
    const ret = await this.prisma.supplierReturn.create({
      data: {
        number,
        supplierId: dto.supplierId || null,
        storeId: dto.storeId,
        reason: dto.reason || 'Near expiry',
        notes: dto.notes || null,
        totalCost: Math.round(total),
        createdBy: staffId || null,
        items: {
          create: items.map((i) => {
            const b: any = byId.get(i.batchId);
            return { batchId: i.batchId, itemId: b.itemId, quantity: num(i.quantity), unitCost: num(b.buyingPrice) };
          }),
        },
      },
    });
    return { status: 200, data: ret, message: `Return ${number} saved as a draft. Send it when the stock leaves the shop.` };
  }

  /** Stock leaves the shop: deduct it and mark the return as sent. */
  async sendReturn(id: string, staffId: string) {
    const ret = await this.prisma.supplierReturn.findUnique({ where: { id }, include: { items: true } });
    if (!ret) throw new NotFoundException('Return not found.');
    if (ret.status !== 'DRAFT') throw new BadRequestException('Only draft returns can be sent.');
    await this.prisma.$transaction(async (tx: any) => {
      const claimed = await tx.supplierReturn.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'SENT', sentAt: new Date() } });
      if (!claimed.count) throw new BadRequestException('This return was already sent.');
      for (const i of ret.items) {
        await changeBatchStock(tx, {
          storeId: ret.storeId,
          batchId: i.batchId,
          delta: -num(i.quantity),
          employeeId: staffId,
          source: 'Supplier Return',
          description: `Returned to supplier (${ret.number})${ret.reason ? ` · ${ret.reason}` : ''}`,
        });
      }
    });
    return { status: 200, data: { id }, message: `Return ${ret.number} sent — stock deducted.` };
  }

  async creditReturn(id: string, amount: number) {
    const ret = await this.prisma.supplierReturn.findUnique({ where: { id } });
    if (!ret) throw new NotFoundException('Return not found.');
    if (ret.status !== 'SENT') throw new BadRequestException('Mark the return as sent first.');
    const updated = await this.prisma.supplierReturn.update({ where: { id }, data: { status: 'CREDITED', creditAmount: Math.max(0, Math.round(num(amount))), creditedAt: new Date() } });
    return { status: 200, data: updated, message: 'Supplier credit recorded.' };
  }

  async cancelReturn(id: string) {
    const res = await this.prisma.supplierReturn.updateMany({ where: { id, status: 'DRAFT' }, data: { status: 'CANCELLED' } });
    if (!res.count) throw new BadRequestException('Only draft returns can be cancelled.');
    return { status: 200, data: { id }, message: 'Return cancelled.' };
  }
}
