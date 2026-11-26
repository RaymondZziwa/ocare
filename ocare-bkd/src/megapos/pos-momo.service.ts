import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { MarzClient, networkFor, normaliseUgPhone } from 'src/mobile/marz.client';
import { AppPaymentsService } from 'src/mobile/payments.service';
import { SystemPosService } from 'src/sales/systemPos.service';
import { CreateSystemSaleDto } from 'src/dto/systemSale.dto';

/* eslint-disable @typescript-eslint/no-explicit-any */

// Marz only accepts plain UUID v4 references, so till payments are recognised by looking them up.
const POS_WALLET_PURPOSE = 'POS_MOMO';
const num = (v: any) => Number(v ?? 0) || 0;

/**
 * Mobile money at the till (MTN MoMo / Airtel Money through Marz).
 *
 *  1. The cashier enters the customer's number → we check the sale (stock, prices) without
 *     saving it, then ask Marz to collect  momo share + service charge  (UGX 800 by default).
 *  2. The customer approves on their phone. Marz calls back (or the till polls).
 *  3. On success the sale is recorded from the saved cart, and ONLY the momo share of the
 *     cart is credited to the pharmacy's "Mobile Money Sales" wallet. The service charge is
 *     recorded on the payment and the sale, never credited.
 */
/** MegaPOS's fee on each till mobile-money payment (UGX). */
export const POS_MOMO_FEE = Math.max(0, Math.round(Number(process.env.POS_MOMO_SERVICE_CHARGE ?? 1000)) || 0);
/** What Marz takes from each successful collection. */
export const MARZ_COLLECTION_RATE = Math.min(0.2, Math.max(0, Number(process.env.MARZ_COLLECTION_RATE ?? 0.03)));

/**
 * What the customer is asked to pay for a mobile-money amount: enough that after Marz's 3%
 * the pharmacy still gets the full amount and MegaPOS gets at least its fee. Rounded up to 50.
 * Keep in step with momoChargeFor() in the Portal (pages/sales/pos/checkoutModal.tsx).
 */
export function posMomoCharge(amount: number, fee = POS_MOMO_FEE, rate = MARZ_COLLECTION_RATE) {
  const charged = Math.ceil((amount + fee) / (1 - rate) / 50) * 50;
  return { charged, charge: charged - amount, marz: Math.round(charged * rate), megapos: charged - amount - Math.round(charged * rate) };
}

@Injectable()
export class PosMomoService implements OnModuleInit {
  private readonly logger = new Logger(PosMomoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly marz: MarzClient,
    private readonly payments: AppPaymentsService,
    private readonly pos: SystemPosService,
  ) {}

  onModuleInit() {
    // The fee is set by MegaPOS (POS_MOMO_SERVICE_CHARGE, default 1,000), not by each pharmacy
    void this.prisma.company
      .updateMany({ where: { momoServiceCharge: { not: POS_MOMO_FEE } }, data: { momoServiceCharge: POS_MOMO_FEE } })
      .catch(() => undefined);

    // This wallet only holds Marz mobile-money takings. It must never be the general
    // "sales wallet" (Finance → Wallets), which other features treat differently.
    void this.prisma.wallet
      .updateMany({ where: { purpose: POS_WALLET_PURPOSE, isForSales: true }, data: { isForSales: false } })
      .catch(() => undefined);
    void this.prisma.wallet
      .updateMany({ where: { purpose: POS_WALLET_PURPOSE, name: 'Mobile Money Sales (Marz)' }, data: { name: 'Mobile Money Sales' } })
      .catch(() => undefined);

    this.payments.registerCallbackHandler(async (reference, outcome, reason, payload) => {
      const p = await this.prisma.posMomoPayment.findFirst({ where: { OR: [{ reference }, { marzUuid: reference }] } });
      if (!p) return false;
      const tx = payload?.transaction || payload?.data?.transaction || {};
      await this.prisma.posMomoPayment.update({
        where: { id: p.id },
        data: { rawCallback: payload, providerRef: tx.provider_reference || p.providerRef, marzUuid: p.marzUuid || tx.uuid || undefined },
      });
      if (outcome === 'successful') await this.complete(p.id);
      else if (outcome === 'failed') await this.fail(p.id, reason || 'The customer did not approve the payment.');
      return true;
    });
  }

  private async serviceFee() {
    const c = await this.prisma.company.findFirst({ select: { momoServiceCharge: true } });
    return Math.max(0, Number(c?.momoServiceCharge ?? POS_MOMO_FEE));
  }

  /** Step 1: send the payment request to the customer's phone. */
  async initiate(dto: CreateSystemSaleDto & { phone: string }) {
    const phone = normaliseUgPhone(dto.phone);
    const { phone: _p, ...sale } = dto as any;
    sale.offlineRef = undefined; // a till id is set when the sale is recorded

    // Check stock, prices and the tenders without saving anything
    const check: any = await this.pos.saveSale(sale, { dryRun: true });
    const total = num(check.data.total);
    const tenders: any[] = check.data.tenders;
    const momoTender = tenders.find((t) => t.method === 'momo');
    if (!momoTender) throw new BadRequestException('Add a mobile-money payment to this sale first.');
    const amount = Math.round(num(momoTender.amount));
    if (amount < 500) throw new BadRequestException('Mobile money payments must be at least UGX 500.');
    // The customer pays the cart + MegaPOS's fee + Marz's 3% on the whole payment,
    // so the pharmacy gets the full cart amount and MegaPOS keeps its fee.
    const { charge, charged } = posMomoCharge(amount, await this.serviceFee());

    const reference = randomUUID();
    const payment = await this.prisma.posMomoPayment.create({
      data: {
        reference,
        phone,
        network: networkFor(phone),
        amount,
        serviceCharge: charge,
        charged,
        storeId: sale.storeId,
        cashierId: sale.soldBy,
        salePayload: { ...sale, payments: sale.payments?.length ? sale.payments : [{ method: 'momo', amount: total }] },
      },
    });

    try {
      const store = await this.prisma.store.findUnique({ where: { id: sale.storeId }, select: { name: true } });
      const started = await this.marz.collect(charged, phone, `${store?.name || 'Pharmacy'} sale`.slice(0, 60), reference);
      await this.prisma.posMomoPayment.update({
        where: { id: payment.id },
        data: { marzUuid: started.providerUuid, providerRef: started.providerRef || undefined },
      });
      if (started.status === 'successful' && started.providerUuid) {
        await this.complete(payment.id); // sandbox accounts (MARZ_SANDBOX_IS_PAID=true) succeed at once
      } else if (started.status === 'failed') {
        await this.fail(payment.id, started.message || 'Mobile money request was refused.');
      }
    } catch (err) {
      await this.fail(payment.id, (err as Error).message || 'Could not reach mobile money.');
      throw err;
    }
    return this.status(payment.id);
  }

  /** Step 2: the till asks every few seconds. Asks Marz directly if no callback came yet. */
  async status(id: string) {
    let p = await this.prisma.posMomoPayment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Payment not found.');
    if (p.status === 'PENDING' && p.marzUuid && Date.now() - p.createdAt.getTime() > 10_000) {
      const s = await this.marz.collectionStatus(p.marzUuid);
      if (s === 'successful') await this.complete(p.id);
      else if (s === 'failed') await this.fail(p.id, 'The customer did not approve the payment.');
      p = (await this.prisma.posMomoPayment.findUnique({ where: { id } }))!;
    }
    // A request nobody answered for 5 minutes is treated as expired on the till side
    const expired = p.status === 'PENDING' && Date.now() - p.createdAt.getTime() > 5 * 60_000;
    const sale = p.saleId
      ? await this.prisma.shopSale.findUnique({ where: { id: p.saleId }, include: { rxDispensing: { select: { id: true } } } })
      : null;
    return {
      status: 200,
      message: 'ok',
      data: {
        id: p.id,
        status: p.status,
        expired,
        phone: p.phone,
        network: p.network,
        amount: num(p.amount),
        serviceCharge: num(p.serviceCharge),
        charged: num(p.charged),
        failureReason: p.failureReason,
        sale: sale ? { ...sale, rxDispensingId: (sale as any).rxDispensing?.id || null } : null,
      },
    };
  }

  /** Cashier gave up waiting (customer changed their mind). A late approval is still honoured. */
  async cancel(id: string) {
    const p = await this.prisma.posMomoPayment.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Payment not found.');
    if (p.status !== 'PENDING') return this.status(id);
    await this.fail(id, 'Cancelled at the till');
    return this.status(id);
  }

  private async fail(id: string, reason: string) {
    await this.prisma.posMomoPayment.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'FAILED', failureReason: reason.slice(0, 300), completedAt: new Date() },
    });
  }

  /** Paid: record the sale once and credit the wallet once. Safe to call repeatedly. */
  async complete(id: string) {
    // Claim it (a late approval after "cancel" still counts — the customer paid)
    const claimed = await this.prisma.posMomoPayment.updateMany({
      where: { id, status: { in: ['PENDING', 'FAILED'] }, saleId: null },
      data: { status: 'SUCCESSFUL', completedAt: new Date(), failureReason: null },
    });
    if (claimed.count !== 1) return;
    const p = (await this.prisma.posMomoPayment.findUnique({ where: { id } }))!;
    // Only money Marz actually collected reaches the wallet
    if (!p.marzUuid && !p.providerRef && !p.rawCallback) {
      this.logger.error(`POS momo ${p.id} marked paid without a Marz transaction — not credited`);
      await this.prisma.posMomoPayment.update({ where: { id }, data: { status: 'FAILED', failureReason: 'No matching mobile money transaction found' } });
      return;
    }

    let saleId: string | null = null;
    try {
      const payload: any = { ...(p.salePayload as any), offlineRef: `momo-${p.id}` };
      const res: any = await this.pos.saveSale(payload, {
        momo: { paymentId: p.id, amount: num(p.amount), serviceCharge: num(p.serviceCharge), phone: p.phone, reference: p.reference },
      });
      saleId = res?.data?.id || null;
    } catch (err) {
      const msg = (err as any)?.response?.message || (err as Error).message;
      this.logger.error(`POS momo ${p.id} paid but the sale could not be recorded: ${msg}`);
      await this.prisma.posMomoPayment.update({
        where: { id },
        data: { status: 'PAID_SALE_FAILED', failureReason: `Paid, but the sale could not be recorded: ${String(msg).slice(0, 200)}` },
      });
    }

    await this.creditWallet(p.id, num(p.amount), saleId, `Mobile money sale ${p.network || ''} ${p.phone}`.replace(/\s+/g, ' ').trim());
  }

  // ───── Wallet ─────

  private async salesWallet(tx: any = this.prisma) {
    const found = await tx.wallet.findFirst({ where: { purpose: POS_WALLET_PURPOSE } });
    if (found) return found;
    return tx.wallet.create({
      data: { name: 'Mobile Money Sales', purpose: POS_WALLET_PURPOSE, isForSales: false, canBeDeleted: false },
    });
  }

  /** Credits only the cart share. Idempotent on the payment id. */
  private async creditWallet(paymentId: string, amount: number, saleId: string | null, description: string) {
    try {
      await this.prisma.$transaction(async (tx: any) => {
        const wallet = await this.salesWallet(tx);
        const updated = await tx.wallet.update({ where: { id: wallet.id }, data: { balance: { increment: amount } } });
        await tx.walletLedgerEntry.create({
          data: {
            walletId: wallet.id,
            type: 'CREDIT',
            amount,
            balanceAfter: updated.balance,
            description: description.slice(0, 190),
            reference: `momo:${paymentId}`,
            saleId,
          },
        });
      });
    } catch (err: any) {
      if (err?.code === 'P2002') return; // already credited
      throw err;
    }
  }

  async wallet(q: { page?: number }) {
    const wallet = await this.salesWallet();
    const page = Math.max(1, Number(q.page) || 1);
    const take = 50;
    const [entries, total, pending, problems, charges] = await Promise.all([
      this.prisma.walletLedgerEntry.findMany({ where: { walletId: wallet.id }, orderBy: { createdAt: 'desc' }, skip: (page - 1) * take, take }),
      this.prisma.walletLedgerEntry.count({ where: { walletId: wallet.id } }),
      this.prisma.posMomoPayment.count({ where: { status: 'PENDING', createdAt: { gt: new Date(Date.now() - 10 * 60_000) } } }),
      this.prisma.posMomoPayment.findMany({ where: { status: 'PAID_SALE_FAILED' }, orderBy: { createdAt: 'desc' }, take: 50 }),
      this.prisma.posMomoPayment.aggregate({ where: { status: { in: ['SUCCESSFUL', 'PAID_SALE_FAILED'] } }, _sum: { serviceCharge: true, amount: true }, _count: true }),
    ]);
    return {
      status: 200,
      message: 'ok',
      data: {
        wallet: { id: wallet.id, name: wallet.name, balance: num(wallet.balance) },
        entries,
        total,
        page,
        pageSize: take,
        pending,
        problems: problems.map((p: any) => ({ id: p.id, phone: p.phone, amount: num(p.amount), reason: p.failureReason, createdAt: p.createdAt })),
        lifetime: { payments: charges._count, salesAmount: num(charges._sum.amount), serviceCharges: num(charges._sum.serviceCharge) },
      },
    };
  }

  async recent(storeId?: string) {
    const rows = await this.prisma.posMomoPayment.findMany({
      where: storeId ? { storeId } : {},
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, phone: true, network: true, amount: true, serviceCharge: true, charged: true, status: true, failureReason: true, saleId: true, createdAt: true, completedAt: true },
    });
    return { status: 200, message: 'ok', data: rows };
  }
}
