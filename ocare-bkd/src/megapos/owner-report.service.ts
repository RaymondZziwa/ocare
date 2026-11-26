import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { PrismaService } from 'src/prisma/prisma.service';
import { CloseOutService } from 'src/operations/close-out.service';
import { StockAlertsService } from 'src/operations/stock-alerts.service';
import { kampalaDay, kampalaToday } from 'src/operations/kampala-time';
import { BrandingService } from './branding.service';
import { ReconciliationService } from 'src/finance/payouts/reconciliation.service';

/* eslint-disable @typescript-eslint/no-explicit-any */

const CHECK_EVERY_MS = 5 * 60_000;
const ugx = (n: number) => `UGX ${new Intl.NumberFormat('en-UG').format(Math.round(n || 0))}`;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const kampalaHHMM = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(11, 16);

/**
 * The owner's end-of-day email: takings per branch, cash difference, mobile money,
 * expiring stock and what's running low. Sent every evening at the time set in Settings.
 */
@Injectable()
export class OwnerReportService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OwnerReportService.name);
  private timer: NodeJS.Timeout | null = null;
  private resend: Resend | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly closeOut: CloseOutService,
    private readonly alerts: StockAlertsService,
    private readonly branding: BrandingService,
    private readonly recon: ReconciliationService,
  ) {
    const key = this.config.get<string>('RESEND_API_KEY');
    if (key) this.resend = new Resend(key);
  }

  onModuleInit() {
    if (process.env.OWNER_REPORT_DISABLED === 'true') return;
    this.timer = setInterval(() => void this.tick(), CHECK_EVERY_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Every 5 minutes: once the report time has passed today and it hasn't gone yet, send it. */
  private async tick() {
    try {
      const c: any = await this.prisma.company.findFirst();
      if (!c?.ownerReportEmails) return;
      const today = kampalaToday();
      if (kampalaHHMM() < (c.ownerReportTime || '21:00')) return;
      if (c.ownerReportLastSent === today) return;
      // Claim it (safe with more than one server)
      const claimed = await this.prisma.company.updateMany({
        where: { id: c.id, OR: [{ ownerReportLastSent: null }, { ownerReportLastSent: { not: today } }] },
        data: { ownerReportLastSent: today },
      });
      if (!claimed.count) return;
      await this.send(today);
    } catch (err) {
      this.logger.error(`Owner report failed: ${(err as Error).message}`);
    }
  }

  async build(date?: string) {
    const { date: day, start, end } = kampalaDay(date);
    const b = (await this.branding.publicBranding()).data;
    const stores = await this.prisma.store.findMany({ where: { OR: [{ isForSales: true }, { isForAppSales: true }] }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    const perStore = [] as any[];
    for (const s of stores) {
      const r: any = await this.closeOut.report(day, s.id);
      const shifts = await this.prisma.cashShift.findMany({ where: { storeId: s.id, closedAt: { gte: start, lt: end } }, select: { variance: true } });
      const shiftVariance = shifts.reduce((a: number, x: any) => a + Number(x.variance || 0), 0);
      perStore.push({
        name: s.name,
        total: r.grandTotal,
        posCount: r.pos.count,
        appCount: r.app.count,
        discount: r.pos.discount,
        refunds: r.refunds.total,
        byMethod: r.pos.byPaymentMethod,
        expectedCash: r.expectedCash,
        closeOut: r.closeOut,
        shiftsClosed: shifts.length,
        shiftVariance,
        topItems: r.topItems.slice(0, 5),
      });
    }
    const momo = await this.prisma.posMomoPayment.aggregate({ where: { status: { in: ['SUCCESSFUL', 'PAID_SALE_FAILED'] }, completedAt: { gte: start, lt: end } }, _sum: { amount: true }, _count: true });
    const wallet = await this.prisma.wallet.findFirst({ where: { purpose: 'POS_MOMO' }, select: { balance: true } });
    const recon: any = await this.recon.latest().catch(() => null);
    const stock = (await this.alerts.summary({})).data as any;
    const reorder = (await this.alerts.reorder({})) as any;
    const expiring = (await this.alerts.expiring({ expiryDays: 30 })) as any;

    const totals = {
      takings: perStore.reduce((a, s) => a + s.total, 0),
      sales: perStore.reduce((a, s) => a + s.posCount + s.appCount, 0),
      discount: perStore.reduce((a, s) => a + s.discount, 0),
      refunds: perStore.reduce((a, s) => a + s.refunds, 0),
    };
    return { day, b, perStore, totals, momo: { count: momo._count, total: Number(momo._sum.amount || 0), walletBalance: Number(wallet?.balance || 0) }, recon, stock, reorder, expiring };
  }

  html(d: any) {
    const brand = d.b.primaryColor || '#0F3A89';
    const dateLabel = new Date(`${d.day}T12:00:00Z`).toLocaleDateString('en-UG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const row = (l: string, v: string, strong = false) =>
      `<tr><td style="padding:6px 0;color:#4b5563;font-size:14px">${l}</td><td style="padding:6px 0;text-align:right;font-size:14px;${strong ? 'font-weight:700;color:#111827' : 'color:#111827'}">${v}</td></tr>`;
    const card = (title: string, body: string) =>
      `<div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;padding:18px 20px;margin:0 0 14px"><h2 style="margin:0 0 10px;font-size:16px;color:${brand}">${title}</h2>${body}</div>`;

    const storesHtml = d.perStore
      .map((s: any) => {
        const cash = s.closeOut
          ? `Closed by ${esc(s.closeOut.closedByName)} — counted ${ugx(s.closeOut.countedCash)}, <strong style="color:${s.closeOut.variance === 0 ? '#047857' : '#b91c1c'}">${s.closeOut.variance > 0 ? '+' : ''}${ugx(s.closeOut.variance)}</strong>`
          : s.shiftsClosed
            ? `${s.shiftsClosed} shift(s) closed, difference <strong style="color:${s.shiftVariance === 0 ? '#047857' : '#b91c1c'}">${s.shiftVariance > 0 ? '+' : ''}${ugx(s.shiftVariance)}</strong>`
            : `<span style="color:#b45309">Not closed yet</span> · expected cash ${ugx(s.expectedCash)}`;
        return card(
          esc(s.name),
          `<table style="width:100%;border-collapse:collapse">
            ${row('Takings', ugx(s.total), true)}
            ${row('Sales', `${s.posCount} at the till · ${s.appCount} online`)}
            ${s.byMethod.map((m: any) => row(`&nbsp;&nbsp;${esc(m.label)}`, ugx(m.total))).join('')}
            ${s.discount ? row('Discounts given', ugx(s.discount)) : ''}
            ${s.refunds ? row('Refunds', ugx(s.refunds)) : ''}
            ${row('Cash', cash)}
          </table>
          ${s.topItems.length ? `<p style="margin:12px 0 4px;font-size:13px;color:#6b7280">Best sellers</p><p style="margin:0;font-size:13px;color:#111827">${s.topItems.map((i: any) => `${esc(i.name)} (${i.quantity})`).join(' · ')}</p>` : ''}`,
        );
      })
      .join('');

    const exp = d.expiring.rows.filter((r: any) => r.band !== 'expired').slice(0, 8);
    const low = d.reorder.rows.slice(0, 10);
    const stockHtml = card(
      'Stock to act on',
      `<table style="width:100%;border-collapse:collapse">
        ${row('Expired, still on shelves', `${d.stock.expired} batch(es) · ${ugx(d.stock.expiredValue)} at cost`)}
        ${row('Expiring in 30 days', `${d.expiring.summary.within30.count} batch(es)`)}
        ${row('Out of stock', String(d.stock.outOfStock))}
        ${row('Low / reorder soon', String(d.stock.low + d.stock.reorder))}
      </table>
      ${exp.length ? `<p style="margin:14px 0 6px;font-size:13px;font-weight:700;color:#111827">Expiring soon</p>${exp.map((r: any) => `<p style="margin:0 0 4px;font-size:13px;color:#374151">${esc(r.itemName)} · batch ${esc(r.batchNumber)} · ${r.quantity} left · <span style="color:#b45309">${r.daysLeft} days</span></p>`).join('')}` : ''}
      ${low.length ? `<p style="margin:14px 0 6px;font-size:13px;font-weight:700;color:#111827">Reorder</p>${low.map((r: any) => `<p style="margin:0 0 4px;font-size:13px;color:#374151">${esc(r.itemName)} · ${r.current} left${r.suggestedQty ? ` · order <strong>${r.suggestedQty}</strong>` : ''}</p>`).join('')}` : ''}`,
    );

    return `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:Segoe UI,Helvetica,Arial,sans-serif">
<div style="max-width:600px;margin:0 auto;padding:24px 16px">
  <div style="background:${brand};border-radius:16px;padding:22px 24px;color:#ffffff;margin:0 0 14px">
    <p style="margin:0;font-size:13px;opacity:.8">${esc(d.b.brandName)} · Daily report</p>
    <h1 style="margin:6px 0 2px;font-size:22px">${esc(d.b.name)}</h1>
    <p style="margin:0;font-size:14px;opacity:.85">${dateLabel}</p>
    <p style="margin:16px 0 0;font-size:30px;font-weight:800">${ugx(d.totals.takings)}</p>
    <p style="margin:2px 0 0;font-size:13px;opacity:.85">${d.totals.sales} sales${d.totals.discount ? ` · ${ugx(d.totals.discount)} discounts` : ''}${d.totals.refunds ? ` · ${ugx(d.totals.refunds)} refunds` : ''}</p>
  </div>
  ${storesHtml || card('No sales branches', '<p style="margin:0;color:#6b7280">Add a store marked for sales to see takings here.</p>')}
  ${card('Mobile money at the till', `<table style="width:100%;border-collapse:collapse">${row('Payments today', `${d.momo.count} · ${ugx(d.momo.total)}`)}${row('Wallet balance', ugx(d.momo.walletBalance), true)}</table>`)}
  ${d.recon ? card('Mobile money check', `<p style="margin:0;font-size:14px;color:${d.recon.issueCount ? '#b91c1c' : '#047857'}">${d.recon.issueCount ? `<strong>${d.recon.issueCount} transaction(s) don't match the payment records</strong> (${esc(d.recon.fromDate)}). Open Finance → Payment Reconciliation.` : `All ${d.recon.checked} mobile money transactions for ${esc(d.recon.fromDate)} match the payment records.`}${d.recon.fixed ? ` ${d.recon.fixed} late one(s) were finished automatically.` : ''}</p>`) : ''}
  ${stockHtml}
  <p style="margin:18px 0 0;text-align:center;font-size:12px;color:#9ca3af">Sent by ${esc(d.b.brandName)} for ${esc(d.b.name)}${/^megapos$/i.test(String(d.b.brandName || '').trim()) ? '' : ' · Powered by MegaPOS'}. Change who receives this in Settings → Branding &amp; settings.</p>
</div></body></html>`;
  }

  async send(date?: string, onlyTo?: string[]) {
    const c: any = await this.prisma.company.findFirst();
    const to = onlyTo?.length ? onlyTo : String(c?.ownerReportEmails || '').split(/[,;\s]+/).filter(Boolean);
    if (!to.length) throw new BadRequestException('Add at least one report email in Settings first.');
    const from = this.config.get<string>('FROM_EMAIL');
    if (!this.resend || !from) throw new BadRequestException('Email is not set up on the server (RESEND_API_KEY and FROM_EMAIL).');
    const d = await this.build(date);
    const subject = `${d.b.name} — ${ugx(d.totals.takings)} on ${new Date(`${d.day}T12:00:00Z`).toLocaleDateString('en-UG', { day: 'numeric', month: 'short' })}`;
    const { error } = await this.resend.emails.send({ from: `${d.b.brandName} <${from.replace(/^.*<|>.*$/g, '')}>`, to, subject, html: this.html(d) });
    if (error) {
      this.logger.error(`Resend error: ${error.message}`);
      throw new BadRequestException(`Email failed: ${error.message}`);
    }
    this.logger.log(`Owner report for ${d.day} sent to ${to.length} recipient(s)`);
    return { status: 200, message: `Report sent to ${to.join(', ')}`, data: { day: d.day, to } };
  }
}
