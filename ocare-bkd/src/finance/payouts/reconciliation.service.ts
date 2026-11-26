import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { MarzClient, MarzStatus } from 'src/mobile/marz.client';
import { AppPaymentsService } from 'src/mobile/payments.service';
import { PayoutsService, UTILITY_LABEL } from './payouts.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const num = (v: any) => Number(v ?? 0) || 0;
const kampalaToday = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(new Date(`${d}T12:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10);

type Ours = 'successful' | 'failed' | 'pending';
type Kind = 'POS_MOMO' | 'APP_PAYMENT' | 'REFUND' | 'WITHDRAW_MOMO' | 'WITHDRAW_BANK' | 'BILL';
interface Check {
  kind: Kind;
  id: string;
  label: string;
  ours: Ours;
  amount: number;
  lookupId: string; // what to ask Marz with
  reference: string;
  createdAt: Date;
  phone?: string | null;
}
export interface ReconIssue {
  severity: 'high' | 'medium' | 'low';
  type: 'MISSING_AT_MARZ' | 'WE_PAID_MARZ_FAILED' | 'WE_FAILED_MARZ_PAID' | 'AMOUNT_MISMATCH' | 'STILL_PENDING' | 'NOT_CHECKED';
  kind: Kind;
  recordId: string;
  label: string;
  reference: string;
  ours: Ours;
  marz: string | null;
  amount: number;
  marzAmount?: number | null;
  createdAt: Date;
  advice: string;
}

const KIND_LABEL: Record<Kind, string> = {
  POS_MOMO: 'Till mobile money',
  APP_PAYMENT: 'App payment',
  REFUND: 'Refund',
  WITHDRAW_MOMO: 'Withdrawal (mobile money)',
  WITHDRAW_BANK: 'Bank transfer',
  BILL: 'Bill payment',
};

/**
 * Checks every Marz transaction MegaPOS made against Marz's own record of it, one by one,
 * using our reference. The Marz account is shared with other businesses, so we never read
 * the whole statement — only what we started.
 *
 * Pending records that Marz has finished are settled automatically (the same as a late callback).
 * Real disagreements are listed for someone to look at.
 */
@Injectable()
export class ReconciliationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReconciliationService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly marz: MarzClient,
    private readonly payments: AppPaymentsService,
    private readonly payouts: PayoutsService,
  ) {}

  onModuleInit() {
    if (process.env.MARZ_RECON_DISABLED === 'true') return;
    this.timer = setInterval(() => void this.tick(), 10 * 60_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Once a day after 06:00 Kampala: check yesterday (and anything still pending from the week). */
  private async tick() {
    try {
      const hhmm = new Date(Date.now() + 3 * 3600_000).toISOString().slice(11, 16);
      if (hhmm < (process.env.MARZ_RECON_TIME || '06:00')) return;
      const today = kampalaToday();
      const c: any = await this.prisma.company.findFirst({ select: { id: true, reconLastRun: true } });
      if (!c || c.reconLastRun === today) return;
      const claimed = await this.prisma.company.updateMany({ where: { id: c.id, OR: [{ reconLastRun: null }, { reconLastRun: { not: today } }] }, data: { reconLastRun: today } });
      if (!claimed.count) return;
      const y = addDays(today, -1);
      await this.run({ from: y, to: y, automatic: true });
    } catch (err) {
      this.logger.error(`Automatic reconciliation failed: ${(err as Error).message}`);
    }
  }

  private async collect(from: string, to: string): Promise<Check[]> {
    const gte = new Date(`${from}T00:00:00+03:00`);
    const lt = new Date(new Date(`${to}T00:00:00+03:00`).getTime() + 86400_000);
    // Anything still pending from the week before is included too, so it gets finished
    const pendingSince = new Date(gte.getTime() - 7 * 86400_000);
    const inRange = { createdAt: { gte, lt } };
    const or = (pending: any) => ({ OR: [inRange, { ...pending, createdAt: { gte: pendingSince, lt } }] });

    const [pos, app, refunds, withdraws, bills] = await Promise.all([
      this.prisma.posMomoPayment.findMany({ where: or({ status: 'PENDING' }), select: { id: true, reference: true, marzUuid: true, status: true, charged: true, phone: true, createdAt: true } }),
      this.prisma.appPayment.findMany({ where: or({ status: 'PENDING' }), select: { id: true, reference: true, providerUuid: true, status: true, amount: true, phone: true, createdAt: true } }),
      this.prisma.refund.findMany({ where: { destination: 'MOBILE_MONEY', reference: { not: null }, ...or({ status: 'PROCESSING' }) }, select: { id: true, reference: true, status: true, amount: true, phone: true, createdAt: true } }),
      this.prisma.withdrawHistory.findMany({
        where: or({ status: { in: ['PENDING', 'PROCESSING'] } }),
        select: { id: true, reference: true, providerUuid: true, status: true, amount: true, type: true, createdAt: true, channel: { select: { name: true, type: true, phoneNumber: true } } },
      }),
      this.prisma.billPayment.findMany({ where: or({ status: 'PENDING' }), select: { id: true, reference: true, providerUuid: true, status: true, amount: true, utilityCode: true, meterNumber: true, createdAt: true } }),
    ]);
    const st = (s: string): Ours => (['SUCCESSFUL', 'COMPLETED', 'PAID_SALE_FAILED'].includes(s) ? 'successful' : s === 'FAILED' ? 'failed' : 'pending');
    const list: Check[] = [];
    for (const p of pos as any[]) list.push({ kind: 'POS_MOMO', id: p.id, label: `Till payment ${p.phone}`, ours: st(p.status), amount: num(p.charged), lookupId: p.marzUuid || p.reference, reference: p.reference, createdAt: p.createdAt, phone: p.phone });
    for (const p of app as any[]) list.push({ kind: 'APP_PAYMENT', id: p.id, label: `App payment ${p.phone}`, ours: st(p.status), amount: num(p.amount), lookupId: p.providerUuid || p.reference, reference: p.reference, createdAt: p.createdAt, phone: p.phone });
    for (const r of refunds as any[]) list.push({ kind: 'REFUND', id: r.id, label: `Refund to ${r.phone}`, ours: st(r.status), amount: num(r.amount), lookupId: r.reference, reference: r.reference, createdAt: r.createdAt, phone: r.phone });
    for (const w of withdraws as any[]) {
      const bank = (w.type || w.channel?.type) === 'BANK_TRANSFER';
      // A withdrawal that never reached Marz (failed before sending) has nothing to compare
      if (!w.providerUuid && w.status === 'FAILED') continue;
      list.push({
        kind: bank ? 'WITHDRAW_BANK' : 'WITHDRAW_MOMO',
        id: w.id,
        label: `${bank ? 'Bank transfer' : 'Withdrawal'} to ${w.channel?.name || ''}`.trim(),
        ours: st(w.status),
        amount: num(w.amount),
        lookupId: w.providerUuid || w.reference,
        reference: w.reference,
        createdAt: w.createdAt,
      });
    }
    for (const b of bills as any[]) {
      if (b.status === 'FAILED' && !b.providerUuid) continue;
      list.push({ kind: 'BILL', id: b.id, label: `${UTILITY_LABEL[b.utilityCode] || b.utilityCode} ${b.meterNumber}`, ours: st(b.status), amount: num(b.amount), lookupId: b.reference, reference: b.reference, createdAt: b.createdAt });
    }
    return list;
  }

  /** Marz's view of one record. */
  private async ask(c: Check): Promise<{ status: MarzStatus; raw: string; amount: number | null } | null | undefined> {
    if (c.kind === 'WITHDRAW_BANK') {
      if (c.lookupId === c.reference) return null; // never got a Marz reference
      const s = await this.marz.bankTransferStatus(c.lookupId);
      return s ? { status: s.status, raw: s.status, amount: null } : undefined;
    }
    if (c.kind === 'BILL') {
      const s = await this.marz.billStatus(c.reference);
      return s ? { status: s.status, raw: s.status, amount: null } : undefined;
    }
    let t = await this.marz.transaction(c.lookupId);
    if (t === null && c.lookupId !== c.reference) t = await this.marz.transaction(c.reference);
    if (t === undefined) return undefined;
    if (t === null) return null;
    return { status: t.status, raw: t.rawStatus, amount: t.amount };
  }

  /** Settles a record we still had as pending, as if the callback had arrived. */
  private async settle(c: Check, outcome: MarzStatus) {
    if (outcome === 'pending') return false;
    if (c.kind === 'WITHDRAW_BANK' || c.kind === 'WITHDRAW_MOMO') {
      await this.payouts.settleWithdraw(c.id, outcome, outcome === 'failed' ? 'Reported as failed by the payment service (found by reconciliation).' : undefined);
      return true;
    }
    if (c.kind === 'BILL') {
      await this.payouts.settleBill(c.id, outcome, outcome === 'failed' ? 'Reported as failed by the payment service (found by reconciliation).' : undefined);
      return true;
    }
    const res: any = await this.payments.handleCallback({
      event_type: 'reconciliation',
      transaction: { reference: c.reference, uuid: c.lookupId !== c.reference ? c.lookupId : undefined, status: outcome === 'successful' ? 'completed' : 'failed' },
    });
    return res?.status === 'ok';
  }

  async run(q: { from?: string; to?: string; automatic?: boolean }, staffId?: string) {
    if (this.running) throw new BadRequestException('A reconciliation is already running. Try again in a minute.');
    if (!this.marz.isConfigured()) throw new BadRequestException('Marz is not set up.');
    const today = kampalaToday();
    const from = q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from) ? q.from : addDays(today, -1);
    const to = q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to) ? q.to : from;
    if (from > to) throw new BadRequestException('"From" must be before "to".');
    if ((new Date(to).getTime() - new Date(from).getTime()) / 86400_000 > 31) throw new BadRequestException('Check at most 31 days at a time.');
    this.running = true;
    try {
      const checks = await this.collect(from, to);
      const issues: ReconIssue[] = [];
      let matched = 0;
      let fixed = 0;
      const limit = Math.min(checks.length, Number(process.env.MARZ_RECON_MAX || 1500));

      for (let i = 0; i < limit; i += 5) {
        await Promise.all(
          checks.slice(i, i + 5).map(async (c) => {
            const m = await this.ask(c);
            const base = { kind: c.kind, recordId: c.id, label: c.label, reference: c.reference, ours: c.ours, amount: c.amount, createdAt: c.createdAt };
            if (m === undefined) {
              issues.push({ ...base, severity: 'low', type: 'NOT_CHECKED', marz: null, advice: "The payment service couldn't be asked about this one. It will be checked again next time." });
              return;
            }
            if (m === null) {
              if (c.ours === 'successful')
                issues.push({ ...base, severity: 'high', type: 'MISSING_AT_MARZ', marz: null, advice: 'We recorded this as done but the payment service has no record of it. Contact support before doing anything else.' });
              else if (c.ours === 'pending' && Date.now() - c.createdAt.getTime() > 3600_000) {
                // Never reached Marz: let the normal pending check finish it (refunds wallets where needed)
                issues.push({ ...base, severity: 'low', type: 'STILL_PENDING', marz: null, advice: 'The payment service has no record of it. Use "Check pending" on Transactions to close it.' });
              } else matched++;
              return;
            }
            if (c.ours === 'pending') {
              if (m.status === 'pending') {
                if (Date.now() - c.createdAt.getTime() > 3600_000)
                  issues.push({ ...base, severity: 'low', type: 'STILL_PENDING', marz: m.raw, advice: 'Still processing after more than an hour.' });
                else matched++;
                return;
              }
              if (await this.settle(c, m.status).catch(() => false)) {
                fixed++;
                return;
              }
            }
            if (c.ours === 'successful' && m.status === 'failed') {
              issues.push({
                ...base,
                severity: 'high',
                type: 'WE_PAID_MARZ_FAILED',
                marz: m.raw,
                advice: c.kind === 'POS_MOMO' || c.kind === 'APP_PAYMENT' ? 'We recorded the customer as having paid, but the payment service says it failed. Check the sale and ask the customer to pay again.' : 'We recorded this as sent, but the payment service says it failed. The money may not have left — check before retrying.',
              });
              return;
            }
            if (c.ours === 'failed' && m.status === 'successful') {
              issues.push({
                ...base,
                severity: 'high',
                type: 'WE_FAILED_MARZ_PAID',
                marz: m.raw,
                advice:
                  c.kind === 'POS_MOMO' || c.kind === 'APP_PAYMENT'
                    ? 'The payment service collected this money but we recorded it as failed. The customer was charged — record the sale or refund them.'
                    : 'This money was sent but we recorded it as failed and gave it back to the wallet. Take it out of the wallet again or contact support.',
              });
              return;
            }
            if (m.amount != null && c.amount && Math.abs(m.amount - c.amount) >= 1 && m.status === 'successful') {
              issues.push({ ...base, severity: 'medium', type: 'AMOUNT_MISMATCH', marz: m.raw, marzAmount: m.amount, advice: `The payment service shows UGX ${m.amount.toLocaleString()} but we recorded UGX ${c.amount.toLocaleString()}.` });
              return;
            }
            matched++;
          }),
        );
      }
      if (checks.length > limit) {
        issues.push({ severity: 'low', type: 'NOT_CHECKED', kind: 'POS_MOMO', recordId: '', label: `${checks.length - limit} more not checked`, reference: '', ours: 'pending', marz: null, amount: 0, createdAt: new Date(), advice: 'Too many to check at once — run a shorter date range.' });
      }
      const order = { high: 0, medium: 1, low: 2 };
      issues.sort((a, b) => order[a.severity] - order[b.severity] || b.createdAt.getTime() - a.createdAt.getTime());
      const saved = await this.prisma.marzReconciliation.create({
        data: {
          fromDate: from,
          toDate: to,
          checked: Math.min(checks.length, limit),
          matched,
          fixed,
          issueCount: issues.filter((i) => i.severity !== 'low').length,
          issues: issues as any,
          automatic: !!q.automatic,
          runBy: staffId || null,
        },
      });
      return {
        status: 200,
        data: { ...saved, kindLabels: KIND_LABEL },
        message: saved.issueCount ? `${saved.issueCount} problem(s) need a look.` : `All ${saved.checked} transactions match the payment records${fixed ? ` (${fixed} pending ones finished)` : ''}.`,
      };
    } finally {
      this.running = false;
    }
  }

  async history() {
    const rows = await this.prisma.marzReconciliation.findMany({ orderBy: { createdAt: 'desc' }, take: 30 });
    return { status: 200, message: 'ok', data: { rows, kindLabels: KIND_LABEL } };
  }

  /** Latest result, for the owner's evening email. */
  async latest() {
    return this.prisma.marzReconciliation.findFirst({ orderBy: { createdAt: 'desc' } });
  }
}
