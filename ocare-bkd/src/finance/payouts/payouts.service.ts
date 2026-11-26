import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { MarzClient, MarzError, MarzStatus, mapMarzStatus, normaliseUgPhone } from 'src/mobile/marz.client';
import { AppPaymentsService } from 'src/mobile/payments.service';
import { TransferMailService } from './transfer-mail.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const num = (v: any) => Number(v ?? 0) || 0;
const MOMO_MIN = 500;
const MOMO_MAX = 10_000_000;
/** Smallest bank transfer (BANK_MIN_AMOUNT, default UGX 50,000). */
export const BANK_MIN = Math.max(2_500, Math.round(Number(process.env.BANK_MIN_AMOUNT ?? 50_000)) || 50_000);
const BILL_MIN = 1_000;
export const BILL_UTILITIES = ['LIGHT', 'NWSC', 'DSTV', 'GOTV'] as const;
export type BillUtility = (typeof BILL_UTILITIES)[number];

const tiersFromEnv = (name: string, fallback: { max: number; charge: number }[]) => {
  try {
    const t = JSON.parse(process.env[name] || '');
    if (Array.isArray(t) && t.length)
      return t.map((x: any) => ({ max: x.max == null ? Infinity : Number(x.max), charge: Math.max(0, Number(x.charge) || 0) })).sort((x, y) => x.max - y.max);
  } catch {
    /* use the standard table */
  }
  return fallback;
};
const pick = (tiers: { max: number; charge: number }[], amount: number) => (tiers.find((t) => amount <= t.max) || tiers[tiers.length - 1]).charge;

/** Marz's bank transfer charges by amount (UGX). Override with MARZ_BANK_TRANSFER_TIERS. */
export const BANK_TIERS = tiersFromEnv('MARZ_BANK_TRANSFER_TIERS', [
  { max: 250_000, charge: 5_000 },
  { max: 500_000, charge: 6_000 },
  { max: 1_000_000, charge: 9_000 },
  { max: 2_000_000, charge: 13_500 },
  { max: 50_000_000, charge: 16_500 },
]);
/** MegaPOS's fee on each bank transfer, by amount (UGX). Override with PLATFORM_BANK_FEE_TIERS. */
export const PLATFORM_FEE_TIERS = tiersFromEnv('PLATFORM_BANK_FEE_TIERS', [
  { max: 100_000, charge: 2_500 },
  { max: 200_000, charge: 3_500 },
  { max: 300_000, charge: 4_000 },
  { max: 500_000, charge: 5_000 },
  { max: 1_000_000, charge: 6_000 },
  { max: 2_000_000, charge: 8_000 },
  { max: Infinity, charge: 9_000 },
]);

/** Marz's charge for a bank transfer of this amount. */
export const marzBankCharge = (amount: number) => pick(BANK_TIERS, amount);
/** MegaPOS's fee for a bank transfer of this amount. */
export const platformBankFee = (amount = 0) => pick(PLATFORM_FEE_TIERS, amount);

/** The business pays the whole Marz charge (MegaPOS's fee is added separately). */
export const splitBankCharge = (amount: number, charge = marzBankCharge(amount)) => ({ charge, business: charge, platform: 0 });

/** Everything the business pays on a transfer of this amount: the "bank charges" it sees. */
export const bankServiceCharge = (amount: number) => marzBankCharge(amount) + platformBankFee(amount);

/** Amount bands where the service charge doesn't change (for "All" and the Portal's table). */
const bands = () => {
  const edges = [...new Set([...BANK_TIERS, ...PLATFORM_FEE_TIERS].map((t) => t.max).filter((m) => Number.isFinite(m)))].sort((a, b) => a - b);
  const out: { min: number; max: number; charge: number }[] = [];
  let lo = BANK_MIN;
  for (const e of edges) {
    if (e < lo) continue;
    out.push({ min: lo, max: e, charge: bankServiceCharge(e) });
    lo = e + 1;
  }
  return out;
};

/** Service charge the business pays, by transfer amount (what the Portal shows). */
export const chargeTable = () => bands().map((b) => ({ max: b.max, charge: b.charge }));

/** The most that can be sent from a balance once the service charge comes off. */
export const maxBankAmount = (balance: number) => {
  let best = 0;
  for (const b of bands()) {
    const cand = Math.min(b.max, Math.floor(balance - b.charge));
    if (cand >= b.min) best = Math.max(best, cand);
  }
  return best;
};
export const UTILITY_LABEL: Record<string, string> = { LIGHT: 'UEDCL Yaka (electricity)', NWSC: 'NWSC (water)', DSTV: 'DSTV', GOTV: 'GOtv' };

/**
 * Money going out through Marz:
 *  - withdrawals from a wallet to a verified mobile money number (send-money) or bank account (bank-transfer);
 *  - bill payments (UEDCL Yaka, NWSC, DSTV, GOtv) paid from a wallet.
 *
 * The wallet is debited when the request is made (with a ledger line) and refunded
 * automatically if Marz reports that it failed. Final status comes from the Marz callback,
 * or from asking Marz (refresh) when the callback is late.
 */
@Injectable()
export class PayoutsService implements OnModuleInit {
  private readonly logger = new Logger(PayoutsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly marz: MarzClient,
    private readonly payments: AppPaymentsService,
    private readonly transferMail: TransferMailService,
  ) {}

  onModuleInit() {
    this.payments.registerCallbackHandler(async (reference, outcome, reason, payload) => {
      const tx = payload?.transaction || {};
      const w = await this.prisma.withdrawHistory.findFirst({ where: { OR: [{ reference }, { providerUuid: reference }] } });
      if (w) {
        await this.prisma.withdrawHistory.update({
          where: { id: w.id },
          data: { providerRef: w.providerRef || (tx.provider_reference !== w.reference ? tx.provider_reference : undefined) || undefined },
        });
        await this.settleWithdraw(w.id, outcome, reason);
        return true;
      }
      const b = await this.prisma.billPayment.findFirst({
        where: { OR: [{ reference }, { providerUuid: reference }, { platformRef: reference }] },
      });
      if (b) {
        const token = payload?.bill_payment?.uedcl_token || payload?.transaction?.bill_payment?.uedcl_token || null;
        await this.prisma.billPayment.update({ where: { id: b.id }, data: { rawCallback: payload, ...(token ? { token } : {}) } });
        await this.settleBill(b.id, outcome, reason);
        return true;
      }
      return false;
    });
  }

  // ───────────── wallet helpers ─────────────

  /** Takes money out of a wallet if it has enough. Idempotent on ledgerRef. */
  private async debit(tx: any, walletId: string, amount: number, ledgerRef: string, description: string, allowNegative = false) {
    const res = await tx.wallet.updateMany({
      where: allowNegative ? { id: walletId } : { id: walletId, balance: { gte: amount } },
      data: { balance: { decrement: amount } },
    });
    if (res.count !== 1) {
      const w = await tx.wallet.findUnique({ where: { id: walletId }, select: { balance: true, name: true } });
      if (!w) throw new NotFoundException('Wallet not found.');
      throw new BadRequestException(`Not enough money in "${w.name}" (balance UGX ${num(w.balance).toLocaleString()}).`);
    }
    const w = await tx.wallet.findUnique({ where: { id: walletId }, select: { balance: true } });
    await tx.walletLedgerEntry.create({
      data: { walletId, type: 'DEBIT', amount, balanceAfter: w.balance, description: description.slice(0, 190), reference: ledgerRef },
    });
  }

  private async credit(tx: any, walletId: string, amount: number, ledgerRef: string, description: string) {
    const exists = await tx.walletLedgerEntry.findUnique({ where: { reference: ledgerRef } });
    if (exists) return;
    const w = await tx.wallet.update({ where: { id: walletId }, data: { balance: { increment: amount } } });
    await tx.walletLedgerEntry.create({
      data: { walletId, type: 'CREDIT', amount, balanceAfter: w.balance, description: description.slice(0, 190), reference: ledgerRef },
    });
  }

  /** Friendly check that the Marz account itself holds enough (the wallets are our own records of it). */
  private async ensureMarzBalance(amount: number) {
    let bal: Awaited<ReturnType<MarzClient['balance']>> | null = null;
    try {
      bal = await this.marz.balance();
    } catch {
      return; // Marz will refuse the payout itself if the money isn't there
    }
    if (bal.frozen) throw new BadRequestException('Payouts are paused right now. Contact support.');
    if (bal.available != null && bal.available < amount) {
      // The Marz account is shared with other apps, so never show its balance here
      throw new BadRequestException("This can't be sent right now. Try again later or contact support.");
    }
  }

  // ───────────── withdrawals ─────────────

  /** What a withdrawal from this wallet to this channel would cost, and the most that can be sent. */
  async quote(walletId: string, channelId: string) {
    const [wallet, channel] = await Promise.all([
      this.prisma.wallet.findUnique({ where: { id: walletId } }),
      this.prisma.withdrawChannel.findUnique({ where: { id: channelId } }),
    ]);
    if (!wallet || !channel) throw new NotFoundException('Choose the wallet and channel.');
    const isBank = channel.type === 'BANK_TRANSFER';
    const balance = num(wallet.balance);
    const maxAmount = isBank ? maxBankAmount(balance) : Math.min(Math.floor(balance), MOMO_MAX);
    const platformFee = 0; // included in the service charge below
    const atMax = isBank && maxAmount > 0 ? { business: bankServiceCharge(maxAmount) } : { business: 0 };
    return {
      status: 200,
      message: 'ok',
      data: {
        balance,
        type: channel.type,
        platformFee,
        maxAmount,
        // the service charge the business pays when sending maxAmount
        estimatedMarzCharge: atMax.business,
        // service charge by amount, for the withdraw window (the business's part only)
        tiers: isBank ? chargeTable() : [],
      },
    };
  }

  async withdraw(dto: { walletId: string; channelId: string; amount: number; description?: string; scheduled?: boolean }, staffId?: string) {
    const amount = Math.round(num(dto.amount));
    const [wallet, channel] = await Promise.all([
      this.prisma.wallet.findUnique({ where: { id: dto.walletId } }),
      this.prisma.withdrawChannel.findUnique({ where: { id: dto.channelId } }),
    ]);
    if (!wallet) throw new NotFoundException('Wallet not found.');
    if (!channel) throw new NotFoundException('Withdraw channel not found.');
    if (!channel.isVerified) throw new BadRequestException('Verify this channel first (Finance → Withdraw channels).');

    const isMomo = channel.type === 'MOBILE_MONEY';
    if (isMomo && (amount < MOMO_MIN || amount > MOMO_MAX))
      throw new BadRequestException(`Mobile money withdrawals must be between UGX ${MOMO_MIN.toLocaleString()} and ${MOMO_MAX.toLocaleString()}.`);
    if (!isMomo && amount < BANK_MIN) throw new BadRequestException(`Bank transfers must be at least UGX ${BANK_MIN.toLocaleString()}.`);
    const platformFee = isMomo ? 0 : platformBankFee(amount);
    const split = isMomo ? { charge: 0, business: 0, platform: 0 } : splitBankCharge(amount);
    if (num(wallet.balance) < amount + platformFee + split.business)
      throw new BadRequestException(
        isMomo
          ? `Not enough money in "${wallet.name}" (balance UGX ${num(wallet.balance).toLocaleString()}).`
          : `Not enough money in "${wallet.name}": UGX ${amount.toLocaleString()} + bank charges UGX ${(split.business + platformFee).toLocaleString()} is more than the balance (UGX ${num(wallet.balance).toLocaleString()}).`,
      );
    if (!isMomo) {
      const busy = await this.prisma.withdrawHistory.findFirst({
        where: { type: 'BANK_TRANSFER', status: { in: ['PENDING', 'PROCESSING'] }, createdAt: { gt: new Date(Date.now() - 2 * 86400_000) } },
      });
      if (busy) throw new BadRequestException('A bank transfer is still being processed. Only one can run at a time — wait for it to finish.');
    }
    await this.ensureMarzBalance(amount + split.charge);

    const description = (dto.description?.trim() || `Withdrawal to ${channel.name}`).slice(0, 255);
    const reference = randomUUID();
    const record = await this.prisma.$transaction(async (tx: any) => {
      const w = await tx.withdrawHistory.create({
        data: {
          amount,
          walletId: wallet.id,
          channelId: channel.id,
          description,
          reference,
          status: 'PENDING',
          type: channel.type,
          initiatedBy: staffId || null,
          platformFee,
          scheduled: !!dto.scheduled,
          charge: split.business,
          marzCharge: split.charge,
          platformShare: split.platform,
        },
      });
      await this.debit(tx, wallet.id, amount, `withdraw:${w.id}`, `${dto.scheduled ? 'Automatic withdrawal' : 'Withdrawal'} to ${channel.name}${channel.accountName ? ` (${channel.accountName})` : ''}`);
      // One "Bank charges" line for the pharmacy (the transfer charge + MegaPOS's fee, recorded separately)
      if (split.business + platformFee > 0)
        await this.debit(tx, wallet.id, split.business + platformFee, `withdraw-fee:${w.id}`, `Bank charges · transfer to ${channel.name}`);
      return w;
    });

    // Only the Marz call decides "failed": a later database hiccup must not refund money that already left.
    let momo: Awaited<ReturnType<MarzClient['send']>> | null = null;
    let bank: Awaited<ReturnType<MarzClient['bankTransfer']>> | null = null;
    try {
      if (isMomo) momo = await this.marz.send(amount, channel.phoneNumber!, description, reference);
      else
        bank = await this.marz.bankTransfer({
          amount,
          description,
          bankName: channel.bank!,
          accountNumber: channel.accountNumber!,
          accountName: channel.accountName || undefined,
        });
    } catch (err) {
      if ((err as MarzError).code === 'NETWORK') {
        // We don't know if Marz got it. Leave it processing; "Refresh" checks with Marz and refunds if it never arrived.
        await this.prisma.withdrawHistory.update({ where: { id: record.id }, data: { status: 'PROCESSING', failureReason: 'No answer from the payment service yet.' } });
        throw new BadRequestException('The payment service did not answer. The withdrawal is marked as processing; use Refresh in Transactions in a few minutes.');
      }
      await this.settleWithdraw(record.id, 'failed', (err as Error).message);
      throw err;
    }

    if (momo) {
      await this.prisma.withdrawHistory.update({
        where: { id: record.id },
        data: { providerUuid: momo.providerUuid, providerRef: momo.providerRef, rawResponse: momo.raw, status: 'PROCESSING' },
      });
      if (momo.status !== 'pending') await this.settleWithdraw(record.id, momo.status, momo.message);
    } else if (bank) {
      // Marz's own figure when it gives one; if it differs from the table, re-split and correct the wallet
      const actual = bank.charge || Math.max(0, bank.total - amount) || split.charge;
      const re = splitBankCharge(amount, actual);
      await this.prisma.withdrawHistory.update({
        where: { id: record.id },
        data: { providerUuid: bank.reference || null, providerRef: bank.providerRef, rawResponse: bank.raw, charge: re.business, marzCharge: re.charge, platformShare: re.platform, status: 'PROCESSING' },
      });
      const diff = re.business - split.business;
      if (diff !== 0) {
        await this.prisma.$transaction((tx: any) =>
          diff > 0
            ? this.debit(tx, wallet.id, diff, `withdraw-fee-adjust:${record.id}`, `Bank charges adjustment`, true)
            : this.credit(tx, wallet.id, -diff, `withdraw-fee-adjust:${record.id}`, `Bank charges adjustment`),
        );
      }
      if (bank.status !== 'pending') await this.settleWithdraw(record.id, bank.status);
    }
    return { status: 200, data: await this.withdrawView(record.id), message: 'Withdrawal sent. It will show as completed once confirmed.' };
  }

  /** Final status of a withdrawal, exactly once. Failed → the wallet gets its money (and any fee) back. */
  async settleWithdraw(id: string, outcome: MarzStatus, reason?: string) {
    if (outcome === 'pending') return;
    const final = outcome === 'successful' ? 'COMPLETED' : 'FAILED';
    let justCompleted = false;
    await this.prisma.$transaction(async (tx: any) => {
      const claimed = await tx.withdrawHistory.updateMany({
        where: { id, status: { in: ['PENDING', 'PROCESSING'] } },
        data: {
          status: final,
          transaction_completed_at: new Date(),
          failureReason: final === 'FAILED' ? (reason || 'The transfer failed.').slice(0, 1000) : null,
        },
      });
      if (claimed.count === 1 && final === 'COMPLETED') justCompleted = true;
      if (claimed.count !== 1 || final === 'COMPLETED') return;
      const w = await tx.withdrawHistory.findUnique({ where: { id }, include: { channel: { select: { name: true } } } });
      const back = num(w.amount) + num(w.charge) + num(w.platformFee);
      await this.credit(tx, w.walletId, back, `withdraw-refund:${id}`, `Refund: withdrawal to ${w.channel?.name || 'channel'} failed`);
    });
    // Tell the report list the money reached the bank (once, in the background)
    if (justCompleted) void this.transferMail.bankTransferCompleted(id);
  }

  private async withdrawView(id: string) {
    const w = await this.prisma.withdrawHistory.findUnique({ where: { id }, include: { channel: true, wallet: { select: { name: true } } } });
    return w;
  }

  // ───────────── bill payments ─────────────

  async billOptions() {
    const [areas, dstv, gotv] = await Promise.all([
      this.marz.nwscAreas().catch(() => []),
      this.marz.bouquets('dstv').catch(() => []),
      this.marz.bouquets('gotv').catch(() => []),
    ]);
    const saved = await this.prisma.billAccount.findMany({ orderBy: { label: 'asc' } });
    return {
      status: 200,
      message: 'ok',
      data: {
        utilities: BILL_UTILITIES.map((code) => ({ code, label: UTILITY_LABEL[code] })),
        nwscAreas: areas,
        bouquets: { DSTV: dstv, GOTV: gotv },
        saved,
      },
    };
  }

  private checkBill(dto: { utilityCode: string; meterNumber: string; area?: string; bouquetCode?: string }) {
    const code = String(dto.utilityCode || '').toUpperCase();
    if (!(BILL_UTILITIES as readonly string[]).includes(code)) throw new BadRequestException('Choose UEDCL, NWSC, DSTV or GOtv.');
    const meter = String(dto.meterNumber || '').trim();
    if (!meter) throw new BadRequestException(code === 'LIGHT' ? 'Enter the meter number.' : code === 'NWSC' ? 'Enter the NWSC account number.' : 'Enter the smartcard / IUC number.');
    if (code === 'NWSC' && !dto.area) throw new BadRequestException('Choose the NWSC area.');
    if ((code === 'DSTV' || code === 'GOTV') && !dto.bouquetCode) throw new BadRequestException('Choose the package (bouquet).');
    return { code, meter };
  }

  /** Looks up the customer name / balance for a meter or account before paying. */
  async verifyBill(dto: { utilityCode: string; meterNumber: string; area?: string; bouquetCode?: string }) {
    const { code, meter } = this.checkBill(dto);
    const d = await this.marz.billVerify({ utilityCode: code, meterNumber: meter, area: dto.area, bouquetCode: dto.bouquetCode });
    const c = d.customer_details || d.customer || d;
    return {
      status: 200,
      message: c?.customer_name ? `Account holder: ${c.customer_name}` : 'Account found',
      data: {
        customerName: c?.customer_name || null,
        customerRef: c?.customer_ref || null,
        outstandingBalance: c?.outstanding_balance ?? null,
        area: c?.area || dto.area || null,
        bouquetPrice: d?.bouquet?.price?.raw ?? d?.bouquet_price ?? null,
      },
    };
  }

  async payBill(
    dto: { walletId: string; utilityCode: string; meterNumber: string; amount: number; phone: string; area?: string; bouquetCode?: string; customerName?: string; save?: boolean; label?: string },
    staffId?: string,
  ) {
    const { code, meter } = this.checkBill(dto);
    const amount = Math.round(num(dto.amount));
    if (amount < BILL_MIN) throw new BadRequestException(`Bill payments must be at least UGX ${BILL_MIN.toLocaleString()}.`);
    const phone = normaliseUgPhone(dto.phone);
    const wallet = await this.prisma.wallet.findUnique({ where: { id: dto.walletId } });
    if (!wallet) throw new NotFoundException('Choose the wallet to pay from.');
    if (num(wallet.balance) < amount)
      throw new BadRequestException(`Not enough money in "${wallet.name}" (balance UGX ${num(wallet.balance).toLocaleString()}).`);
    const dup = await this.prisma.billPayment.findFirst({
      where: { utilityCode: code, meterNumber: meter, amount, status: { in: ['PENDING', 'SUCCESSFUL'] }, createdAt: { gt: new Date(Date.now() - 3 * 60_000) } },
    });
    if (dup) throw new BadRequestException('The same bill was just paid. Check Transactions before paying again.');
    await this.ensureMarzBalance(amount);

    const reference = randomUUID();
    const label = `${UTILITY_LABEL[code]} · ${meter}${dto.customerName ? ` (${dto.customerName})` : ''}`;
    const bill = await this.prisma.$transaction(async (tx: any) => {
      const b = await tx.billPayment.create({
        data: {
          reference,
          utilityCode: code,
          meterNumber: meter,
          area: dto.area || null,
          bouquetCode: dto.bouquetCode || null,
          customerName: dto.customerName || null,
          phone,
          amount,
          total: amount,
          walletId: wallet.id,
          initiatedBy: staffId || null,
          description: label.slice(0, 190),
        },
      });
      await this.debit(tx, wallet.id, amount, `bill:${b.id}`, `Bill payment: ${label}`);
      return b;
    });

    if (dto.save) {
      await this.prisma.billAccount
        .upsert({
          where: { utilityCode_meterNumber: { utilityCode: code, meterNumber: meter } },
          create: { label: dto.label || label, utilityCode: code, meterNumber: meter, area: dto.area, bouquetCode: dto.bouquetCode, customerName: dto.customerName, phone },
          update: { label: dto.label || undefined, area: dto.area, bouquetCode: dto.bouquetCode, customerName: dto.customerName, phone },
        })
        .catch(() => undefined);
    }

    let r: Awaited<ReturnType<MarzClient['billPay']>>;
    try {
      r = await this.marz.billPay({
        reference,
        utilityCode: code,
        meterNumber: meter,
        phone256: phone,
        amount,
        area: dto.area,
        bouquetCode: dto.bouquetCode,
        customerName: dto.customerName,
      });
    } catch (err) {
      if ((err as MarzError).code === 'NETWORK') {
        throw new BadRequestException('The payment service did not answer. The payment is marked as pending; use Refresh in Transactions in a few minutes.');
      }
      await this.settleBill(bill.id, 'failed', (err as Error).message);
      throw err;
    }
    const charge = r.charge || Math.max(0, r.total - amount);
    await this.prisma.billPayment.update({
      where: { id: bill.id },
      data: {
        providerUuid: (r.raw?.data?.transaction?.uuid as string) || null,
        platformRef: r.platformRef,
        providerRef: r.providerRef,
        token: r.token,
        charge,
        total: amount + charge,
        customerName: dto.customerName || r.customerName || null,
        rawResponse: r.raw,
      },
    });
    if (charge > 0) {
      await this.prisma.$transaction((tx: any) => this.debit(tx, wallet.id, charge, `bill-fee:${bill.id}`, `Service charge · ${label}`, true));
    }
    if (r.status !== 'pending') await this.settleBill(bill.id, r.status);
    const saved = await this.prisma.billPayment.findUnique({ where: { id: bill.id } });
    return {
      status: 200,
      data: saved,
      message: saved?.token ? `Paid. Yaka token: ${saved.token}` : saved?.status === 'SUCCESSFUL' ? 'Bill paid.' : 'Bill payment sent. It will show as paid once confirmed.',
    };
  }

  async settleBill(id: string, outcome: MarzStatus, reason?: string) {
    if (outcome === 'pending') return;
    const final = outcome === 'successful' ? 'SUCCESSFUL' : 'FAILED';
    await this.prisma.$transaction(async (tx: any) => {
      const claimed = await tx.billPayment.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: final, completedAt: new Date(), failureReason: final === 'FAILED' ? (reason || 'The payment failed.').slice(0, 1000) : null },
      });
      if (claimed.count !== 1 || final === 'SUCCESSFUL') return;
      const b = await tx.billPayment.findUnique({ where: { id } });
      if (b.walletId) {
        await this.credit(tx, b.walletId, num(b.amount) + num(b.charge), `bill-refund:${id}`, `Refund: ${b.description || 'bill payment'} failed`);
      }
    });
  }

  async listBills(q: { page?: number; status?: string }) {
    const page = Math.max(1, Number(q.page) || 1);
    const take = 50;
    const where: any = q.status ? { status: q.status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.billPayment.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * take, take, include: { wallet: { select: { name: true } } } }),
      this.prisma.billPayment.count({ where }),
    ]);
    return { status: 200, message: 'ok', data: { rows, total, page, pageSize: take } };
  }

  async removeSavedBill(id: string) {
    await this.prisma.billAccount.delete({ where: { id } }).catch(() => undefined);
    return { status: 200, data: null, message: 'Removed.' };
  }

  // ───────────── refreshing from Marz ─────────────

  /** Marz's own record of a transaction we started, by our reference. undefined = couldn't ask; null = not there. */
  private async findMarzTransaction(reference: string): Promise<{ uuid: string; status: MarzStatus } | null | undefined> {
    try {
      const d = await this.marz.transactions({ reference, per_page: 5 });
      const list: any[] = d?.transactions || d?.data || (Array.isArray(d) ? d : []);
      const t = list.find((x) => x?.reference === reference || x?.provider_reference === reference);
      return t ? { uuid: t.uuid, status: mapMarzStatus(t.status) } : null;
    } catch {
      return undefined;
    }
  }

  /** Asks Marz about anything still pending for more than a minute (late or missed callbacks). */
  async refreshPending() {
    const cutoff = new Date(Date.now() - 60_000);
    const [withdraws, bills] = await Promise.all([
      this.prisma.withdrawHistory.findMany({ where: { status: { in: ['PENDING', 'PROCESSING'] }, createdAt: { lt: cutoff } }, take: 30 }),
      this.prisma.billPayment.findMany({ where: { status: 'PENDING', createdAt: { lt: cutoff } }, take: 30 }),
    ]);
    let updated = 0;
    for (const w of withdraws) {
      if (!w.providerUuid) {
        // No answer when it was sent: see whether Marz has it under our reference
        const found = await this.findMarzTransaction(w.reference);
        if (found?.uuid) {
          await this.prisma.withdrawHistory.update({ where: { id: w.id }, data: { providerUuid: found.uuid } });
          if (found.status !== 'pending') {
            await this.settleWithdraw(w.id, found.status);
            updated++;
          }
        } else if (found === null && Date.now() - w.createdAt.getTime() > 15 * 60_000) {
          await this.settleWithdraw(w.id, 'failed', 'The request never went through.');
          updated++;
        }
        continue;
      }
      const s = w.type === 'BANK_TRANSFER' ? await this.marz.bankTransferStatus(w.providerUuid) : await this.marz.sendStatus(w.providerUuid);
      if (s && s.status !== 'pending') {
        await this.settleWithdraw(w.id, s.status, (s as any).reason);
        updated++;
      }
    }
    for (const b of bills) {
      const s = await this.marz.billStatus(b.reference);
      if (s?.token && !b.token) await this.prisma.billPayment.update({ where: { id: b.id }, data: { token: s.token } });
      if (s && s.status !== 'pending') {
        await this.settleBill(b.id, s.status);
        updated++;
      } else if (!s && !b.providerUuid && Date.now() - b.createdAt.getTime() > 15 * 60_000) {
        if ((await this.findMarzTransaction(b.reference)) === null) {
          await this.settleBill(b.id, 'failed', 'The payment never went through.');
          updated++;
        }
      }
    }
    return { status: 200, data: { checked: withdraws.length + bills.length, updated }, message: updated ? `${updated} transaction(s) updated.` : 'Everything is up to date.' };
  }
}
