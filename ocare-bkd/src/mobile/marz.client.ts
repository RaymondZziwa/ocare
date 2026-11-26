import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';

/* eslint-disable @typescript-eslint/no-explicit-any */

export type MarzStatus = 'pending' | 'successful' | 'failed';

export interface MarzStartResult {
  reference: string;
  providerUuid: string | null;
  status: MarzStatus;
  message?: string;
  /** Marz's own reference for the provider (MTN/Airtel/bank) transaction, when given */
  providerRef?: string | null;
  raw?: any;
}

/** Turns any Ugandan number format into 256XXXXXXXXX. Throws if it isn't a mobile number. */
export function normaliseUgPhone(input: string): string {
  const digits = String(input || '').replace(/\D/g, '');
  let local = digits;
  if (local.startsWith('256')) local = local.slice(3);
  if (local.startsWith('0')) local = local.slice(1);
  if (!/^7\d{8}$/.test(local)) {
    throw new BadRequestException('Enter a valid MTN or Airtel number, e.g. 0772 123456.');
  }
  return `256${local}`;
}

/** MTN or Airtel from the number prefix (used for display only). */
export function networkFor(phone256: string): 'MTN' | 'AIRTEL' | null {
  const p = phone256.slice(3, 5);
  if (['76', '77', '78', '79'].includes(p)) return 'MTN';
  if (['70', '74', '75'].includes(p)) return 'AIRTEL';
  return null;
}

/**
 * Marz reports many words for the same outcome; reduce them to three.
 * "sandbox" (a sandbox account's dummy success) only counts as paid when
 * MARZ_SANDBOX_IS_PAID=true — so a live system left in sandbox mode never records unpaid sales.
 */
export function mapMarzStatus(raw: unknown, sandboxIsPaid = process.env.MARZ_SANDBOX_IS_PAID === 'true'): MarzStatus {
  const s = String(raw || '').toLowerCase();
  if (['success', 'successful', 'completed', 'complete', 'paid', 'succeeded'].includes(s)) return 'successful';
  if (s === 'sandbox') return sandboxIsPaid ? 'successful' : 'pending';
  if (['failed', 'failure', 'cancelled', 'canceled', 'rejected', 'declined', 'expired', 'timeout', 'error', 'reversed'].includes(s))
    return 'failed';
  return 'pending';
}

/** Marz requires references to be UUID v4. */
export const isUuidV4 = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);

export class MarzError extends BadRequestException {
  constructor(
    message: string,
    public readonly code?: string,
    public readonly httpStatus?: number,
    public readonly body?: any,
  ) {
    super(message);
  }
}

/**
 * Client for MarzPay (https://wallet.wearemarz.com/documentation):
 * collections, send money (mobile money payouts), bank transfers, bill payments,
 * phone verification, balance and transactions.
 *
 * Settings (.env):
 *   MARZ_AUTH_HEADER   base64("api_key:api_secret")  — required
 *   MARZ_API_BASE      default https://wallet.wearemarz.com/api/v1 (or worked out from MARZ_COLLECTION_BASE_URL)
 *   MARZ_APP_CALLBACK_URL / MARZ_CALLBACK_URL   https://<api>/api/payments/marz/callback
 */
@Injectable()
export class MarzClient {
  private readonly logger = new Logger(MarzClient.name);

  constructor(private readonly config: ConfigService) {}

  // ───── plumbing ─────

  base() {
    const explicit = this.config.get<string>('MARZ_API_BASE');
    if (explicit) return explicit.replace(/\/+$/, '');
    const collect = this.config.get<string>('MARZ_COLLECTION_BASE_URL');
    if (collect) {
      const m = collect.match(/^(https?:\/\/[^/]+\/api\/v\d+)/i);
      if (m) return m[1];
    }
    return 'https://wallet.wearemarz.com/api/v1';
  }

  isConfigured() {
    return !!this.config.get<string>('MARZ_AUTH_HEADER');
  }

  private headers(json = true): Record<string, string> {
    const auth = (this.config.get<string>('MARZ_AUTH_HEADER') || '').replace(/^Basic\s+/i, '').trim();
    if (!auth) throw new BadRequestException('Mobile money is not set up yet (MARZ_AUTH_HEADER is missing).');
    const h: Record<string, string> = { Authorization: `Basic ${auth}`, Accept: 'application/json' };
    // The bank-transfer endpoints document an X-API-Key header; send the key part too.
    try {
      const key = Buffer.from(auth, 'base64').toString('utf8').split(':')[0];
      if (key && /^[\x21-\x7e]+$/.test(key)) h['X-API-Key'] = key;
    } catch {
      /* ignore */
    }
    if (json) h['Content-Type'] = 'application/json';
    return h;
  }

  callbackUrl() {
    const url = (this.config.get<string>('MARZ_APP_CALLBACK_URL') || this.config.get<string>('MARZ_CALLBACK_URL') || '').trim();
    if (!url) {
      this.logger.error('No Marz callback URL: set MARZ_APP_CALLBACK_URL=https://<api-domain>/api/payments/marz/callback');
      return undefined;
    }
    if (!/^https:\/\//i.test(url) || /localhost|127\.0\.0\.1/i.test(url)) {
      this.logger.error(`MARZ callback URL looks wrong for production: "${url}".`);
    }
    return url;
  }

  private messageFrom(json: any, status: number) {
    const errors = json?.errors || json?.data?.errors;
    if (errors && typeof errors === 'object') {
      const first = Object.keys(errors)[0];
      const v = first ? errors[first] : null;
      const text = Array.isArray(v) ? v[0] : typeof v === 'string' ? v : null;
      if (text) return String(text);
    }
    if (typeof json?.message === 'string' && json.message) return json.message;
    if (typeof json?.error === 'string' && json.error) return json.error;
    if (status === 401) return 'The payment service is not set up correctly. Contact support.';
    if (status === 403) return 'This payment service is not available yet. Contact support.';
    return `The payment service could not complete this (${status}).`;
  }

  /** One JSON request to Marz. Throws MarzError with Marz's own message on failure. */
  async request(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>, query?: Record<string, unknown>) {
    const url = new URL(`${this.base()}${path.startsWith('/') ? path : `/${path}`}`);
    for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    const clean = body ? Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined && v !== null && v !== '')) : undefined;

    let res: Awaited<ReturnType<typeof fetch>>;
    try {
      res = await fetch(url, {
        method,
        headers: this.headers(method === 'POST'),
        body: clean ? JSON.stringify(clean) : undefined,
        signal: AbortSignal.timeout(45_000),
      });
    } catch (err) {
      this.logger.error(`Marz ${method} ${path} failed: ${(err as Error).message}`);
      throw new MarzError("We couldn't reach the payment service. Check the internet connection and try again.", 'NETWORK');
    }
    const json = (await res.json().catch(() => ({}))) as any;
    const ok = res.ok && !['error', 'failed'].includes(String(json?.status || '').toLowerCase()) && json?.success !== false;
    if (!ok) {
      const masked = clean?.phone_number ? { ...clean, phone_number: String(clean.phone_number).replace(/\d(?=\d{3})/g, '*') } : clean;
      this.logger.warn(`Marz ${res.status} ${method} ${path}: ${JSON.stringify(json).slice(0, 1500)} | sent ${JSON.stringify(masked || {})}`);
      // Users never see the provider's name
      const msg = this.messageFrom(json, res.status).replace(/marz\s*pay|marz/gi, 'payment service');
      throw new MarzError(msg, json?.error_code || json?.code, res.status, json);
    }
    return json;
  }

  private ref(reference?: string) {
    const r = reference || randomUUID();
    if (!isUuidV4(r)) throw new BadRequestException('Internal error: payment references must be UUIDs.');
    return r;
  }

  // ───── Collections (customer pays) ─────

  /** Sends a payment prompt to the customer's phone. POST /collect-money */
  async collect(amount: number, phone256: string, description: string, reference?: string): Promise<MarzStartResult> {
    const ref = this.ref(reference);
    const json = await this.request('POST', '/collect-money', {
      amount: Math.round(amount),
      phone_number: `+${phone256}`,
      country: 'UG',
      reference: ref,
      description: description.slice(0, 255),
      callback_url: this.callbackUrl(),
    });
    const tx = json?.data?.transaction || {};
    return { reference: ref, providerUuid: tx.uuid || null, status: mapMarzStatus(tx.status), message: json?.message, providerRef: tx.provider_reference || null, raw: json };
  }

  /** Latest state of a collection (GET /collect-money/{uuid}). null if Marz can't be asked. */
  async collectionStatus(providerUuid: string): Promise<MarzStatus | null> {
    try {
      const json = await this.request('GET', `/collect-money/${encodeURIComponent(providerUuid)}`);
      const raw = json?.data?.transaction?.status ?? json?.data?.status;
      return raw ? mapMarzStatus(raw) : null;
    } catch {
      return null;
    }
  }

  // ───── Send money (mobile money payout) ─────

  /** POST /send-money — money from the Marz wallet to a phone. */
  async send(amount: number, phone256: string, description: string, reference?: string): Promise<MarzStartResult> {
    const ref = this.ref(reference);
    const json = await this.request('POST', '/send-money', {
      amount: Math.round(amount),
      phone_number: `+${phone256}`,
      country: 'UG',
      reference: ref,
      description: description.slice(0, 255),
      callback_url: this.callbackUrl(),
    });
    const tx = json?.data?.transaction || {};
    return { reference: ref, providerUuid: tx.uuid || null, status: mapMarzStatus(tx.status), message: json?.message, providerRef: tx.provider_reference || null, raw: json };
  }

  /** GET /send-money/{uuid} */
  async sendStatus(providerUuid: string): Promise<{ status: MarzStatus; raw: any } | null> {
    try {
      const json = await this.request('GET', `/send-money/${encodeURIComponent(providerUuid)}`);
      const raw = json?.data?.transaction?.status ?? json?.data?.status;
      return raw ? { status: mapMarzStatus(raw), raw: json } : null;
    } catch {
      return null;
    }
  }

  // ───── Bank transfers ─────

  /** GET /bank-transfer/banks → [{ code, name, aliases }] */
  async banks(): Promise<Array<{ code: string; name: string; aliases?: string[] }>> {
    const json = await this.request('GET', '/bank-transfer/banks');
    return json?.data?.banks || json?.data || [];
  }

  /** POST /bank-transfer/validate → account holder name */
  async validateBankAccount(bankName: string, accountNumber: string) {
    const json = await this.request('POST', '/bank-transfer/validate', { bank_name: bankName, account_number: accountNumber });
    const d = json?.data || {};
    return {
      valid: d.valid === true || (Number(d.status_code) === 0 && !!d.account_name),
      accountName: d.account_name || null,
      bankCode: d.bank_code || null,
      description: d.status_description || json?.message || null,
      raw: json,
    };
  }

  /** POST /bank-transfer. Marz debits amount + its charge from the Marz wallet. */
  async bankTransfer(p: { amount: number; description: string; bankName: string; accountNumber: string; accountName?: string; branch?: string }) {
    const json = await this.request('POST', '/bank-transfer', {
      amount: Math.round(p.amount),
      description: p.description.slice(0, 500),
      bank_name: p.bankName,
      bank_account_number: p.accountNumber,
      bank_account_name: p.accountName,
      bank_branch: p.branch,
      wallet_source: 'main',
    });
    const bt = json?.data?.bank_transfer || {};
    return {
      reference: String(bt.reference || bt.transaction_uuid || ''),
      status: mapMarzStatus(bt.status),
      charge: Number(bt.charge_amount?.raw ?? 0) || 0,
      total: Number(bt.total_amount?.raw ?? 0) || 0,
      providerRef: bt.provider?.transaction_id || null,
      raw: json,
    };
  }

  /** GET /bank-transfer/{reference} */
  async bankTransferStatus(reference: string): Promise<{ status: MarzStatus; reason?: string; raw: any } | null> {
    try {
      const json = await this.request('GET', `/bank-transfer/${encodeURIComponent(reference)}`);
      const r = json?.data?.bank_transfer_request || json?.data?.bank_transfer || {};
      return r.status ? { status: mapMarzStatus(r.status), reason: r.provider?.status_description, raw: json } : null;
    } catch {
      return null;
    }
  }

  // ───── Bill payments (UEDCL Light, NWSC, DSTV, GOTV) ─────

  async billServices() {
    const json = await this.request('GET', '/bill-payment/services');
    return json?.data?.available_utilities || json?.data || [];
  }

  async nwscAreas(): Promise<string[]> {
    const json = await this.request('GET', '/bill-payment/nwsc/areas');
    return json?.data?.areas || [];
  }

  async bouquets(tv: 'dstv' | 'gotv') {
    const json = await this.request('GET', `/bill-payment/${tv}/bouquet-codes`);
    return json?.data?.bouquet_details || [];
  }

  /** POST /bill-payment/verify → customer details for a meter / account */
  async billVerify(p: { utilityCode: string; meterNumber: string; area?: string; bouquetCode?: string }) {
    const json = await this.request('POST', '/bill-payment/verify', {
      utility_code: p.utilityCode,
      meter_number: p.meterNumber,
      area: p.area,
      bouquet_code: p.bouquetCode,
    });
    return json?.data || {};
  }

  /** POST /bill-payment. Marz debits amount + charge immediately (refunded if it fails). */
  async billPay(p: { reference: string; utilityCode: string; meterNumber: string; phone256: string; amount: number; area?: string; bouquetCode?: string; customerName?: string }) {
    const json = await this.request('POST', '/bill-payment', {
      reference: this.ref(p.reference),
      utility_code: p.utilityCode,
      meter_number: p.meterNumber,
      phone_number: `+${p.phone256}`,
      amount: Math.round(p.amount),
      area: p.area,
      bouquet_code: p.bouquetCode,
      customer_name: p.customerName,
      callback_url: this.callbackUrl(),
    });
    const tx = json?.data?.transaction || {};
    const bp = json?.data?.bill_payment || {};
    return {
      status: mapMarzStatus(tx.status),
      platformRef: tx.reference || null,
      providerRef: tx.provider_reference || null,
      token: bp.uedcl_token || null,
      charge: Number(bp.charge?.raw ?? 0) || 0,
      total: Number(bp.total_amount?.raw ?? 0) || 0,
      customerName: bp.customer_name || null,
      raw: json,
    };
  }

  /** GET /bill-payment/{reference} */
  async billStatus(reference: string) {
    try {
      const json = await this.request('GET', `/bill-payment/${encodeURIComponent(reference)}`);
      const tx = json?.data?.transaction || {};
      const bp = tx.bill_payment || json?.data?.bill_payment || {};
      return tx.status ? { status: mapMarzStatus(tx.status), token: bp.uedcl_token || null, raw: json } : null;
    } catch {
      return null;
    }
  }

  // ───── Account ─────

  /** POST /phone-verification/verify → registered name of a mobile money number */
  async verifyPhone(phone256: string): Promise<{ name: string | null }> {
    const json = await this.request('POST', '/phone-verification/verify', { phone_number: phone256 });
    const d = json?.data || {};
    return { name: d.full_name || [d.first_name, d.last_name].filter(Boolean).join(' ') || null };
  }

  /** GET /balance?country=UG */
  async balance() {
    const json = await this.request('GET', '/balance', undefined, { country: 'UG' });
    const a = json?.data?.account || {};
    const raw = (v: any) => (v == null ? null : Number(v.raw ?? v));
    return {
      businessName: a.business_name || null,
      available: raw(a.available_balance),
      balance: raw(a.balance),
      mode: a.status?.mode || null,
      frozen: !!a.status?.is_frozen,
      withdrawalLimits: a.limits?.withdrawal || null,
    };
  }

  /**
   * One transaction by any of its ids (our reference, Marz uuid, provider reference).
   * null = Marz says it doesn't exist; undefined = couldn't ask (network/other error).
   */
  async transaction(id: string): Promise<{ uuid: string | null; reference: string | null; status: MarzStatus; rawStatus: string; amount: number | null; raw: any } | null | undefined> {
    try {
      const json = await this.request('GET', `/transactions/${encodeURIComponent(id)}`);
      const tx = json?.data?.transaction || json?.transaction || json?.data || {};
      if (!tx || !tx.status) return null;
      const amt = tx.amount?.raw ?? tx.amount;
      return { uuid: tx.uuid || null, reference: tx.reference || null, status: mapMarzStatus(tx.status), rawStatus: String(tx.status), amount: amt == null ? null : Number(amt), raw: json };
    } catch (err) {
      const e = err as MarzError;
      if (e.httpStatus === 404 || e.code === 'TRANSACTION_NOT_FOUND') return null;
      return undefined;
    }
  }

  /** GET /transactions — Marz's own list (for reconciliation) */
  async transactions(q: { page?: number; per_page?: number; type?: string; status?: string; start_date?: string; end_date?: string; reference?: string }) {
    const json = await this.request('GET', '/transactions', undefined, q);
    return json?.data || {};
  }
}
