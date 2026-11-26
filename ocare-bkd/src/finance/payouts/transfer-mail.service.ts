import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { PrismaService } from 'src/prisma/prisma.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const ugx = (n: unknown) => `UGX ${Math.round(Number(n) || 0).toLocaleString('en-UG')}`;

/** 0123456789 → ******6789 (only the last 4 digits show). */
export const maskAccount = (acc?: string | null) => {
  const a = String(acc || '').replace(/\s+/g, '');
  if (a.length <= 4) return '*'.repeat(Math.max(0, a.length - 1)) + a.slice(-1);
  return '*'.repeat(a.length - 4) + a.slice(-4);
};

/**
 * Emails everyone on the owner's daily-report list when money reaches the bank.
 * Sent when the bank transfer completes (manual or automatic). Never blocks the transfer.
 */
@Injectable()
export class TransferMailService {
  private readonly logger = new Logger(TransferMailService.name);
  private readonly resend: Resend | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    const key = this.config.get<string>('RESEND_API_KEY');
    this.resend = key ? new Resend(key) : null;
  }

  async bankTransferCompleted(withdrawId: string) {
    try {
      const from = this.config.get<string>('FROM_EMAIL');
      if (!this.resend || !from) return;
      const c: any = await this.prisma.company.findFirst();
      const to = String(c?.ownerReportEmails || '').split(/[,;\s]+/).filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
      if (!to.length) return;
      const w: any = await this.prisma.withdrawHistory.findUnique({
        where: { id: withdrawId },
        include: { channel: true, wallet: { select: { name: true } } },
      });
      if (!w || w.status !== 'COMPLETED') return;
      const type = w.type || w.channel?.type;
      if (type !== 'BANK_TRANSFER') return;

      const brandName = c?.brandName || 'MegaPOS';
      const business = c?.name || 'Your business';
      const color = /^#[0-9a-f]{6}$/i.test(c?.primaryColor || '') ? c.primaryColor : '#0F3A89';
      const when = new Date(w.transaction_completed_at || w.updatedAt).toLocaleString('en-UG', {
        timeZone: 'Africa/Kampala',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
      const serviceCharge = Number(w.charge || 0) + Number(w.platformFee || 0);
      const acc = maskAccount(w.channel?.accountNumber);
      const bank = w.channel?.bank || 'your bank';
      const row = (k: string, v: string, strong = false) =>
        `<tr><td style="padding:8px 0;color:#6b7280;font-size:14px">${esc(k)}</td><td style="padding:8px 0;text-align:right;font-size:14px;${strong ? 'font-weight:700;color:#111827' : 'color:#111827'}">${esc(v)}</td></tr>`;

      const html = `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<div style="max-width:520px;margin:0 auto;padding:24px 16px">
  <div style="background:${color};color:#fff;border-radius:16px 16px 0 0;padding:20px 24px">
    <p style="margin:0;font-size:13px;opacity:.8">${esc(brandName)} · Bank transfer</p>
    <h1 style="margin:6px 0 0;font-size:22px">${esc(ugx(w.amount))} sent to ${esc(bank)}</h1>
  </div>
  <div style="background:#fff;border-radius:0 0 16px 16px;padding:20px 24px">
    <p style="margin:0 0 12px;font-size:14px;color:#374151">The bank transfer for <strong>${esc(business)}</strong> has been completed.</p>
    <table style="width:100%;border-collapse:collapse">
      ${row('Amount', ugx(w.amount), true)}
      ${row('Bank', bank)}
      ${row('Account number', acc)}
      ${w.channel?.accountName ? row('Account name', w.channel.accountName) : ''}
      ${serviceCharge ? row('Service charge', ugx(serviceCharge)) : ''}
      ${row('From wallet', w.wallet?.name || '—')}
      ${row('Completed', when)}
      ${row('Type', w.scheduled ? 'Automatic withdrawal' : 'Withdrawal')}
      ${row('Reference', String(w.reference).slice(0, 8).toUpperCase())}
    </table>
    <p style="margin:16px 0 0;font-size:12px;color:#9ca3af">Banks can take a few hours to show the money. If you didn't expect this transfer, check Finance → Transactions straight away.</p>
  </div>
  <p style="margin:18px 0 0;text-align:center;font-size:12px;color:#9ca3af">Sent by ${esc(brandName)} to the daily report list (Settings → Branding &amp; settings).</p>
</div></body></html>`;

      const { error } = await this.resend.emails.send({
        from: `${brandName} <${from.replace(/^.*<|>.*$/g, '')}>`,
        to,
        subject: `${ugx(w.amount)} sent to ${bank} (${acc})`,
        html,
      });
      if (error) this.logger.error(`Bank transfer email failed: ${error.message}`);
      else this.logger.log(`Bank transfer email for ${w.id} sent to ${to.length} recipient(s)`);
    } catch (err) {
      this.logger.error(`Bank transfer email failed: ${(err as Error).message}`);
    }
  }
}
