import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { MarzClient, networkFor, normaliseUgPhone } from 'src/mobile/marz.client';
import { UTILITY_LABEL } from './payouts.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const num = (v: any) => Number(v ?? 0) || 0;

export type TxnKind = 'POS_MOMO' | 'APP_PAYMENT' | 'REFUND' | 'WITHDRAW_MOMO' | 'WITHDRAW_BANK' | 'BILL';
export type TxnStatus = 'PENDING' | 'SUCCESSFUL' | 'FAILED' | 'NEEDS_ATTENTION';

export interface Txn {
  id: string; // "<kind>:<row id>"
  kind: TxnKind;
  direction: 'IN' | 'OUT';
  title: string;
  counterparty: string | null; // bank account, meter… (phone rows use phone below)
  phone: string | null; // 256XXXXXXXXX of the mobile money number used
  network: string | null; // MTN / AIRTEL
  phoneName: string | null; // name the number is registered to (Marz)
  amount: number; // money in/out excluding fees
  fee: number; // service charge we add (POS) or Marz's charge (payouts)
  total: number;
  status: TxnStatus;
  reference: string | null;
  providerRef: string | null;
  failureReason: string | null;
  extra: Record<string, any>;
  createdAt: Date;
  completedAt: Date | null;
}

const KIND_LABEL: Record<TxnKind, string> = {
  POS_MOMO: 'Till mobile money payment',
  APP_PAYMENT: 'App payment',
  REFUND: 'Refund to mobile money',
  WITHDRAW_MOMO: 'Withdrawal to mobile money',
  WITHDRAW_BANK: 'Bank transfer',
  BILL: 'Bill payment',
};

const ALL: TxnKind[] = ['POS_MOMO', 'APP_PAYMENT', 'REFUND', 'WITHDRAW_MOMO', 'WITHDRAW_BANK', 'BILL'];

/**
 * One list of every mobile money / Marz transaction: money in (till and app payments)
 * and money out (refunds, withdrawals, bank transfers, bill payments).
 * Cash and card sales are not here — they never touch Marz (see Sales reports).
 */
@Injectable()
export class FinanceTransactionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly marz: MarzClient,
  ) {}

  private phoneInfo(raw?: string | null, network?: string | null) {
    let phone: string | null = null;
    try {
      phone = raw ? normaliseUgPhone(raw) : null;
    } catch {
      phone = raw || null;
    }
    return { phone, network: network || (phone ? networkFor(phone) : null), phoneName: null as string | null };
  }

  /**
   * Fills in the registered mobile money name for the numbers on this page.
   * Names come from Marz phone verification and are kept, so each number is looked up once
   * (numbers Marz couldn't name are retried after a day).
   */
  private async attachNames(rows: Txn[]) {
    const phones = [...new Set(rows.filter((r) => r.phone && !r.phoneName && /^2567\d{8}$/.test(r.phone)).map((r) => r.phone!))];
    if (!phones.length) return;
    const cached = await this.prisma.mobileMoneyName.findMany({ where: { phone: { in: phones } } });
    const names = new Map(cached.map((c: any) => [c.phone, c]));
    const dayAgo = Date.now() - 86400_000;
    const toLookUp = phones.filter((p) => {
      const c: any = names.get(p);
      return !c || (!c.found && c.checkedAt.getTime() < dayAgo);
    }).slice(0, 25);

    if (toLookUp.length && this.marz.isConfigured()) {
      for (let i = 0; i < toLookUp.length; i += 5) {
        await Promise.all(
          toLookUp.slice(i, i + 5).map(async (phone) => {
            let name: string | null = null;
            try {
              name = (await this.marz.verifyPhone(phone)).name;
            } catch {
              name = null;
            }
            const row = { name, network: networkFor(phone), found: !!name, checkedAt: new Date() };
            await this.prisma.mobileMoneyName.upsert({ where: { phone }, create: { phone, ...row }, update: row }).catch(() => undefined);
            names.set(phone, { phone, ...row });
          }),
        );
      }
    }
    for (const r of rows) {
      const c: any = r.phone ? names.get(r.phone) : null;
      if (c?.name && !r.phoneName) r.phoneName = c.name;
    }
  }

  private range(from?: string, to?: string) {
    const now = new Date();
    const start = from ? new Date(`${from}T00:00:00+03:00`) : new Date(now.getTime() - 30 * 86400_000);
    const end = to ? new Date(`${to}T23:59:59.999+03:00`) : now;
    return { gte: start, lte: end };
  }

  private statusWhere(kind: TxnKind, status?: TxnStatus) {
    if (!status) return {};
    const map: Record<TxnKind, Record<TxnStatus, string[]>> = {
      POS_MOMO: { PENDING: ['PENDING'], SUCCESSFUL: ['SUCCESSFUL'], FAILED: ['FAILED'], NEEDS_ATTENTION: ['PAID_SALE_FAILED'] },
      APP_PAYMENT: { PENDING: ['PENDING'], SUCCESSFUL: ['SUCCESSFUL'], FAILED: ['FAILED'], NEEDS_ATTENTION: [] },
      REFUND: { PENDING: ['PROCESSING'], SUCCESSFUL: ['COMPLETED'], FAILED: ['FAILED'], NEEDS_ATTENTION: [] },
      WITHDRAW_MOMO: { PENDING: ['PENDING', 'PROCESSING'], SUCCESSFUL: ['COMPLETED'], FAILED: ['FAILED'], NEEDS_ATTENTION: [] },
      WITHDRAW_BANK: { PENDING: ['PENDING', 'PROCESSING'], SUCCESSFUL: ['COMPLETED'], FAILED: ['FAILED'], NEEDS_ATTENTION: [] },
      BILL: { PENDING: ['PENDING'], SUCCESSFUL: ['SUCCESSFUL'], FAILED: ['FAILED'], NEEDS_ATTENTION: [] },
    };
    return { status: { in: map[kind][status] } };
  }

  private norm(s: string): TxnStatus {
    if (['SUCCESSFUL', 'COMPLETED'].includes(s)) return 'SUCCESSFUL';
    if (s === 'FAILED') return 'FAILED';
    if (s === 'PAID_SALE_FAILED') return 'NEEDS_ATTENTION';
    return 'PENDING';
  }

  private async fetchKind(kind: TxnKind, createdAt: any, status: TxnStatus | undefined, take: number, search?: string): Promise<Txn[]> {
    const sw: any = this.statusWhere(kind, status);
    if (sw.status?.in?.length === 0) return [];
    const like = search?.trim();
    switch (kind) {
      case 'POS_MOMO': {
        const rows = await this.prisma.posMomoPayment.findMany({
          where: { createdAt, ...sw, ...(like ? { OR: [{ phone: { contains: like } }, { reference: { contains: like } }] } : {}) },
          orderBy: { createdAt: 'desc' },
          take,
        });
        const storeIds = [...new Set(rows.map((r: any) => r.storeId))];
        const stores = storeIds.length ? await this.prisma.store.findMany({ where: { id: { in: storeIds } }, select: { id: true, name: true } }) : [];
        const storeName = new Map(stores.map((s: any) => [s.id, s.name]));
        return rows.map((r: any) => ({
          id: `POS_MOMO:${r.id}`,
          kind,
          direction: 'IN',
          title: `${KIND_LABEL[kind]}${storeName.get(r.storeId) ? ` · ${storeName.get(r.storeId)}` : ''}`,
          counterparty: null,
          ...this.phoneInfo(r.phone, r.network),
          amount: num(r.amount),
          // the customer's service charge isn't the pharmacy's money — show only the sale amount
          fee: 0,
          total: num(r.amount),
          status: this.norm(r.status),
          reference: r.reference,
          providerRef: r.providerRef || r.marzUuid,
          failureReason: r.failureReason,
          extra: { saleId: r.saleId, storeId: r.storeId, cashierId: r.cashierId },
          createdAt: r.createdAt,
          completedAt: r.completedAt,
        }));
      }
      case 'APP_PAYMENT': {
        const rows = await this.prisma.appPayment.findMany({
          where: { createdAt, ...sw, ...(like ? { OR: [{ phone: { contains: like } }, { reference: { contains: like } }] } : {}) },
          orderBy: { createdAt: 'desc' },
          take,
          include: { client: { select: { fullName: true } } },
        });
        return rows.map((r: any) => ({
          id: `APP_PAYMENT:${r.id}`,
          kind,
          direction: 'IN',
          title: `${r.purpose === 'WALLET_TOPUP' ? 'App wallet top-up' : 'App order payment'}${r.client?.fullName ? ` · ${r.client.fullName}` : ''}`,
          counterparty: null,
          ...this.phoneInfo(r.phone, r.network),
          amount: num(r.amount),
          fee: 0,
          total: num(r.amount),
          status: this.norm(r.status),
          reference: r.reference,
          providerRef: r.providerRef || r.providerUuid,
          failureReason: r.failureReason,
          extra: { saleId: r.saleId, purpose: r.purpose },
          createdAt: r.createdAt,
          completedAt: r.completedAt,
        }));
      }
      case 'REFUND': {
        const rows = await this.prisma.refund.findMany({
          where: { createdAt, destination: 'MOBILE_MONEY', ...sw, ...(like ? { OR: [{ phone: { contains: like } }, { reference: { contains: like } }] } : {}) },
          orderBy: { createdAt: 'desc' },
          take,
          include: { client: { select: { fullName: true } } },
        });
        return rows.map((r: any) => ({
          id: `REFUND:${r.id}`,
          kind,
          direction: 'OUT',
          title: `${KIND_LABEL[kind]}${r.client?.fullName ? ` · ${r.client.fullName}` : ''}`,
          counterparty: null,
          ...this.phoneInfo(r.phone),
          amount: num(r.amount),
          fee: 0,
          total: num(r.amount),
          status: this.norm(r.status),
          reference: r.reference,
          providerRef: null,
          failureReason: r.failureReason,
          extra: { saleId: r.saleId, reason: r.reason },
          createdAt: r.createdAt,
          completedAt: r.completedAt,
        }));
      }
      case 'WITHDRAW_MOMO':
      case 'WITHDRAW_BANK': {
        const type = kind === 'WITHDRAW_MOMO' ? 'MOBILE_MONEY' : 'BANK_TRANSFER';
        const rows = await this.prisma.withdrawHistory.findMany({
          where: {
            createdAt,
            ...sw,
            OR: [{ type }, { type: null, channel: { type } }],
            ...(like ? { AND: [{ OR: [{ reference: { contains: like } }, { description: { contains: like } }] }] } : {}),
          },
          orderBy: { createdAt: 'desc' },
          take,
          include: { channel: true, wallet: { select: { name: true } } },
        });
        return rows.map((r: any) => ({
          id: `${kind}:${r.id}`,
          kind,
          direction: 'OUT',
          title: `${KIND_LABEL[kind]} · ${r.channel?.name || ''}`.trim(),
          counterparty:
            type === 'MOBILE_MONEY' ? null : [r.channel?.bank, r.channel?.accountNumber, r.channel?.accountName].filter(Boolean).join(' · ') || null,
          ...(type === 'MOBILE_MONEY'
            ? { ...this.phoneInfo(r.channel?.phoneNumber), phoneName: r.channel?.accountName || null }
            : { phone: null, network: null, phoneName: null }),
          amount: num(r.amount),
          fee: num(r.charge) + num(r.platformFee),
          total: num(r.amount) + num(r.charge) + num(r.platformFee),
          status: this.norm(r.status),
          reference: r.reference,
          providerRef: r.providerRef || r.providerUuid,
          failureReason: r.failureReason,
          extra: {
            wallet: r.wallet?.name,
            description: r.description,
            initiatedBy: r.initiatedBy,
            serviceCharge: num(r.charge) + num(r.platformFee),
            automatic: !!r.scheduled,
          },
          createdAt: r.createdAt,
          completedAt: r.transaction_completed_at,
        }));
      }
      case 'BILL': {
        const rows = await this.prisma.billPayment.findMany({
          where: { createdAt, ...sw, ...(like ? { OR: [{ meterNumber: { contains: like } }, { reference: { contains: like } }, { customerName: { contains: like } }] } : {}) },
          orderBy: { createdAt: 'desc' },
          take,
          include: { wallet: { select: { name: true } } },
        });
        return rows.map((r: any) => ({
          id: `BILL:${r.id}`,
          kind,
          direction: 'OUT',
          title: `${UTILITY_LABEL[r.utilityCode] || r.utilityCode}${r.customerName ? ` · ${r.customerName}` : ''}`,
          counterparty: `${r.utilityCode === 'LIGHT' ? 'Meter' : r.utilityCode === 'NWSC' ? 'Account' : 'Smartcard'} ${r.meterNumber}${r.area ? ` (${r.area})` : ''}`,
          ...this.phoneInfo(r.phone),
          amount: num(r.amount),
          fee: num(r.charge),
          total: num(r.amount) + num(r.charge),
          status: this.norm(r.status),
          reference: r.reference,
          providerRef: r.providerRef || r.platformRef,
          failureReason: r.failureReason,
          extra: { token: r.token, wallet: r.wallet?.name, phone: r.phone, bouquet: r.bouquetCode, initiatedBy: r.initiatedBy },
          createdAt: r.createdAt,
          completedAt: r.completedAt,
        }));
      }
    }
  }

  async list(q: { kind?: string; direction?: string; status?: string; from?: string; to?: string; search?: string; page?: number; pageSize?: number }) {
    const page = Math.max(1, Number(q.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(q.pageSize) || 50));
    const createdAt = this.range(q.from, q.to);
    const status = (q.status || undefined) as TxnStatus | undefined;
    let kinds = ALL;
    if (q.kind) kinds = q.kind.split(',').filter((k): k is TxnKind => (ALL as string[]).includes(k));
    if (q.direction === 'IN') kinds = kinds.filter((k) => k === 'POS_MOMO' || k === 'APP_PAYMENT');
    if (q.direction === 'OUT') kinds = kinds.filter((k) => k !== 'POS_MOMO' && k !== 'APP_PAYMENT');

    // Enough rows from each source to fill this page after merging by date
    const take = page * pageSize;
    const lists = await Promise.all(kinds.map((k) => this.fetchKind(k, createdAt, status, take, q.search)));
    const merged = lists.flat().sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const rows = merged.slice((page - 1) * pageSize, page * pageSize);
    await this.attachNames(rows);

    // Totals for the whole period (successful only), not just this page
    const totals = await this.totals(createdAt);
    return { status: 200, message: 'ok', data: { rows, page, pageSize, hasMore: merged.length > page * pageSize, totals } };
  }

  private async totals(createdAt: any) {
    const ok = { createdAt };
    const [pos, app, refunds, withdraws, bills, pendingPos, pendingOut] = await Promise.all([
      this.prisma.posMomoPayment.aggregate({ where: { ...ok, status: { in: ['SUCCESSFUL', 'PAID_SALE_FAILED'] } }, _sum: { amount: true, serviceCharge: true }, _count: true }),
      this.prisma.appPayment.aggregate({ where: { ...ok, status: 'SUCCESSFUL' }, _sum: { amount: true }, _count: true }),
      this.prisma.refund.aggregate({ where: { ...ok, destination: 'MOBILE_MONEY', status: 'COMPLETED' }, _sum: { amount: true }, _count: true }),
      this.prisma.withdrawHistory.aggregate({ where: { ...ok, status: 'COMPLETED' }, _sum: { amount: true, charge: true, platformFee: true }, _count: true }),
      this.prisma.billPayment.aggregate({ where: { ...ok, status: 'SUCCESSFUL' }, _sum: { amount: true, charge: true }, _count: true }),
      this.prisma.posMomoPayment.count({ where: { ...ok, status: 'PENDING' } }),
      Promise.all([
        this.prisma.withdrawHistory.count({ where: { ...ok, status: { in: ['PENDING', 'PROCESSING'] } } }),
        this.prisma.billPayment.count({ where: { ...ok, status: 'PENDING' } }),
      ]),
    ]);
    const moneyIn = num(pos._sum.amount) + num(app._sum.amount);
    const moneyOut = num(refunds._sum.amount) + num(withdraws._sum.amount) + num(bills._sum.amount);
    const marzFees = num(withdraws._sum.charge) + num(bills._sum.charge) + num(withdraws._sum.platformFee); // service charges paid
    const transferFees = 0;
    return {
      moneyIn,
      moneyOut,
      serviceChargesPaid: marzFees,
      marzFees,
      net: moneyIn - moneyOut - marzFees - transferFees,
      counts: { tillPayments: pos._count, appPayments: app._count, refunds: refunds._count, withdrawals: withdraws._count, bills: bills._count },
      pending: pendingPos + pendingOut[0] + pendingOut[1],
    };
  }

  /** Marz's own statement, for reconciliation */
  marzStatement(q: { page?: number; type?: string; status?: string; from?: string; to?: string }) {
    return this.marz
      .transactions({ page: Number(q.page) || 1, per_page: 50, type: q.type, status: q.status, start_date: q.from, end_date: q.to })
      .then((data) => ({ status: 200, message: 'ok', data }));
  }
}
