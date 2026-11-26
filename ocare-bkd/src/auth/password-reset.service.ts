import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'crypto';
import * as bcrypt from 'bcrypt';
import { Resend } from 'resend';
import { PrismaService } from 'src/prisma/prisma.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const LINK_MINUTES = 30;
const GENERIC = "If that email belongs to a staff account, we've sent a link to reset the password. Check your inbox (and spam).";

/**
 * Staff "forgot password":
 *  1. request(email) — if the email belongs to an active staff account, email a one-time link (30 minutes).
 *     The answer is the same either way, so nobody can find out which emails have accounts.
 *  2. check(token) — the reset page checks the link is still valid.
 *  3. reset(token, password) — sets the new password, uses up the link, signs the person out everywhere
 *     and emails a confirmation.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);
  private readonly resend: Resend | null;
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    const key = this.config.get<string>('RESEND_API_KEY');
    this.resend = key ? new Resend(key) : null;
  }

  /** At most 10 requests per 15 minutes from one address. */
  private limit(ip: string) {
    const now = Date.now();
    const list = (this.hits.get(ip) || []).filter((t) => now - t < 15 * 60_000);
    list.push(now);
    this.hits.set(ip, list);
    if (list.length > 10) throw new BadRequestException('Too many requests. Please wait a few minutes and try again.');
  }

  private portalUrl() {
    return (this.config.get<string>('PORTAL_URL') || 'https://ocareportal.netlify.app').replace(/\/+$/, '');
  }

  private async brand() {
    const c: any = await this.prisma.company.findFirst().catch(() => null);
    return {
      app: c?.brandName || 'MegaPOS',
      business: c?.name || '',
      color: /^#[0-9a-f]{6}$/i.test(c?.primaryColor || '') ? c.primaryColor : '#0F3A89',
      poweredBy: !/^megapos$/i.test(String(c?.brandName || 'MegaPOS').trim()),
    };
  }

  private shell(b: { app: string; business: string; color: string; poweredBy: boolean }, title: string, body: string) {
    return `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<div style="max-width:520px;margin:0 auto;padding:24px 16px">
  <div style="background:${b.color};color:#fff;border-radius:16px 16px 0 0;padding:20px 24px">
    <p style="margin:0;font-size:13px;opacity:.8">${esc(b.app)}${b.business ? ` · ${esc(b.business)}` : ''}</p>
    <h1 style="margin:6px 0 0;font-size:21px">${esc(title)}</h1>
  </div>
  <div style="background:#fff;border-radius:0 0 16px 16px;padding:22px 24px;font-size:15px;line-height:1.6;color:#374151">${body}</div>
  <p style="margin:18px 0 0;text-align:center;font-size:12px;color:#9ca3af">${esc(b.app)}${b.poweredBy ? ' · Powered by MegaPOS' : ''}</p>
</div></body></html>`;
  }

  private async send(to: string, subject: string, html: string) {
    const from = this.config.get<string>('FROM_EMAIL');
    if (!this.resend || !from) {
      this.logger.error('Password reset email not sent: RESEND_API_KEY / FROM_EMAIL are not set.');
      return false;
    }
    const b = await this.brand();
    const { error } = await this.resend.emails.send({ from: `${b.app} <${from.replace(/^.*<|>.*$/g, '')}>`, to, subject, html });
    if (error) {
      this.logger.error(`Password reset email failed: ${error.message}`);
      return false;
    }
    return true;
  }

  async request(emailRaw: string, ip = 'unknown') {
    this.limit(ip);
    const email = String(emailRaw || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new BadRequestException('Enter a valid email address.');

    const user = await this.prisma.employee.findFirst({
      where: { email: { equals: email } },
      select: { id: true, firstName: true, email: true, isActive: true, hasAccess: true },
    });
    if (!user || !user.isActive || !user.hasAccess) {
      this.logger.log(`Password reset asked for an unknown or disabled account`);
      return { status: 200, message: GENERIC, data: null };
    }

    // No more than 3 links per account per hour
    const recent = await this.prisma.staffPasswordReset.count({ where: { employeeId: user.id, createdAt: { gt: new Date(Date.now() - 3600_000) } } });
    if (recent >= 3) return { status: 200, message: GENERIC, data: null };

    const token = randomBytes(32).toString('base64url');
    await this.prisma.$transaction([
      // Only the newest link works
      this.prisma.staffPasswordReset.updateMany({ where: { employeeId: user.id, usedAt: null }, data: { usedAt: new Date() } }),
      this.prisma.staffPasswordReset.create({
        data: { employeeId: user.id, tokenHash: hash(token), expiresAt: new Date(Date.now() + LINK_MINUTES * 60_000), requestIp: ip.slice(0, 60) },
      }),
    ]);

    const link = `${this.portalUrl()}/reset-password?token=${encodeURIComponent(token)}`;
    const b = await this.brand();
    const html = this.shell(
      b,
      'Reset your password',
      `<p style="margin:0 0 12px">Hi ${esc(user.firstName)},</p>
       <p style="margin:0 0 18px">We received a request to reset the password for your ${esc(b.app)} account (${esc(user.email)}).</p>
       <p style="margin:0 0 22px;text-align:center"><a href="${esc(link)}" style="display:inline-block;background:${b.color};color:#fff;padding:13px 28px;border-radius:10px;text-decoration:none;font-weight:600">Choose a new password</a></p>
       <p style="margin:0 0 12px;font-size:13px;color:#6b7280">The link works once and expires in ${LINK_MINUTES} minutes. If the button doesn't work, copy this into your browser:</p>
       <p style="margin:0 0 18px;font-size:12px;word-break:break-all;background:#f3f4f6;padding:10px;border-radius:8px;color:#4b5563">${esc(link)}</p>
       <p style="margin:0;font-size:13px;color:#6b7280">If you didn't ask for this, ignore this email — your password stays the same.</p>`,
    );
    await this.send(user.email, `Reset your ${b.app} password`, html);
    return { status: 200, message: GENERIC, data: null };
  }

  private async find(token: string) {
    const t = String(token || '').trim();
    if (!t || t.length < 20) return null;
    const row = await this.prisma.staffPasswordReset.findUnique({
      where: { tokenHash: hash(t) },
      include: { employee: { select: { id: true, firstName: true, email: true, isActive: true, hasAccess: true } } },
    });
    if (!row || row.usedAt || row.expiresAt < new Date() || !row.employee.isActive || !row.employee.hasAccess) return null;
    return row;
  }

  async check(token: string) {
    const row = await this.find(token);
    if (!row) return { status: 200, message: 'This link has expired or was already used.', data: { valid: false } };
    const [name, domain] = row.employee.email.split('@');
    return {
      status: 200,
      message: 'ok',
      data: { valid: true, firstName: row.employee.firstName, email: `${name.slice(0, 2)}${'*'.repeat(Math.max(1, name.length - 2))}@${domain}` },
    };
  }

  async reset(token: string, password: string, ip = 'unknown') {
    this.limit(ip);
    const pw = String(password || '');
    if (pw.length < 8) throw new BadRequestException('Use at least 8 characters.');
    if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw new BadRequestException('Use letters and at least one number.');
    if (pw.length > 128) throw new BadRequestException('That password is too long.');

    const row = await this.find(token);
    if (!row) throw new BadRequestException('This link has expired or was already used. Ask for a new one.');

    const hashed = await bcrypt.hash(pw, 10);
    const now = new Date();
    await this.prisma.$transaction(async (tx: any) => {
      const used = await tx.staffPasswordReset.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
      if (!used.count) throw new BadRequestException('This link was already used. Ask for a new one.');
      // passwordChangedAt signs the person out on every device
      await tx.employee.update({ where: { id: row.employee.id }, data: { password: hashed, passwordChangedAt: now } });
      await tx.staffPasswordReset.updateMany({ where: { employeeId: row.employee.id, usedAt: null }, data: { usedAt: now } });
    });

    const b = await this.brand();
    const when = now.toLocaleString('en-UG', { timeZone: 'Africa/Kampala', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    void this.send(
      row.employee.email,
      `Your ${b.app} password was changed`,
      this.shell(
        b,
        'Your password was changed',
        `<p style="margin:0 0 12px">Hi ${esc(row.employee.firstName)},</p>
         <p style="margin:0 0 12px">The password for your ${esc(b.app)} account was changed on ${esc(when)}. You've been signed out on all devices — sign in again with the new password.</p>
         <p style="margin:0;font-size:13px;color:#6b7280">If this wasn't you, tell your administrator straight away.</p>`,
      ),
    );
    this.logger.log(`Password reset completed for employee ${row.employee.id}`);
    return { status: 200, message: 'Password changed. You can now sign in with your new password.', data: { email: row.employee.email } };
  }
}
