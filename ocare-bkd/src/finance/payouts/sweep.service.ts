import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { BANK_MIN, PayoutsService } from './payouts.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const num = (v: any) => Number(v ?? 0) || 0;
const kampalaNow = () => new Date(Date.now() + 3 * 3600_000).toISOString(); // "YYYY-MM-DDTHH:MM…" in Kampala
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Automatic withdrawals ("sweeps"): at the times set in Settings, everything in the chosen
 * wallet (less what should be kept and the fees) is sent to the chosen withdraw channel.
 *
 * The amount always comes from the wallet's own balance in MegaPOS — never from the Marz
 * account balance, which also holds other businesses' money.
 */
@Injectable()
export class SweepService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SweepService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly payouts: PayoutsService,
  ) {}

  onModuleInit() {
    if (process.env.SWEEPS_DISABLED === 'true') return;
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private parseTimes(s?: string | null) {
    return [...new Set(String(s || '').split(/[,\s]+/).map((t) => t.trim()).filter((t) => TIME.test(t)))].sort();
  }

  async settings() {
    const c: any = await this.prisma.company.findFirst();
    if (!c) throw new NotFoundException('Company settings not found.');
    const [wallets, channels] = await Promise.all([
      this.prisma.wallet.findMany({ select: { id: true, name: true, balance: true, purpose: true }, orderBy: { name: 'asc' } }),
      this.prisma.withdrawChannel.findMany({ where: { isVerified: true }, select: { id: true, name: true, type: true, phoneNumber: true, bank: true, accountNumber: true, accountName: true }, orderBy: { name: 'asc' } }),
    ]);
    const recent = await this.prisma.withdrawHistory.findMany({
      where: { scheduled: true },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: { id: true, amount: true, charge: true, platformFee: true, status: true, createdAt: true, failureReason: true, channel: { select: { name: true } } },
    });
    return {
      status: 200,
      message: 'ok',
      data: {
        enabled: !!c.sweepEnabled,
        walletId: c.sweepWalletId,
        channelId: c.sweepChannelId,
        times: this.parseTimes(c.sweepTimes),
        minAmount: c.sweepMinAmount ?? 5000,
        keepAmount: c.sweepKeepAmount ?? 0,
        lastSlot: c.sweepLastSlot,
        lastResult: c.sweepLastResult,
        wallets: wallets.map((w: any) => ({ ...w, balance: num(w.balance) })),
        channels,
        recent,
      },
    };
  }

  async save(dto: { enabled?: boolean; walletId?: string | null; channelId?: string | null; times?: string[] | string; minAmount?: number; keepAmount?: number }) {
    const c: any = await this.prisma.company.findFirst();
    if (!c) throw new NotFoundException('Company settings not found.');
    const times = this.parseTimes(Array.isArray(dto.times) ? dto.times.join(',') : dto.times ?? c.sweepTimes);
    const walletId = dto.walletId !== undefined ? dto.walletId : c.sweepWalletId;
    const channelId = dto.channelId !== undefined ? dto.channelId : c.sweepChannelId;
    const enabled = dto.enabled !== undefined ? !!dto.enabled : !!c.sweepEnabled;
    if (enabled) {
      if (!walletId) throw new BadRequestException('Choose the wallet to withdraw from.');
      if (!channelId) throw new BadRequestException('Choose the withdraw channel to send to.');
      if (!times.length) throw new BadRequestException('Add at least one time of day (e.g. 20:00).');
      const ch = await this.prisma.withdrawChannel.findUnique({ where: { id: channelId } });
      if (!ch) throw new NotFoundException('Withdraw channel not found.');
      if (!ch.isVerified) throw new BadRequestException('That channel is not verified yet.');
      if (!(await this.prisma.wallet.findUnique({ where: { id: walletId } }))) throw new NotFoundException('Wallet not found.');
    }
    const minAmount = Math.max(500, Math.round(num(dto.minAmount ?? c.sweepMinAmount ?? 5000)));
    const keepAmount = Math.max(0, Math.round(num(dto.keepAmount ?? c.sweepKeepAmount ?? 0)));
    // Don't fire for a time that has already passed today just because it was added now
    const nowSlot = kampalaNow().slice(0, 16).replace('T', ' ');
    await this.prisma.company.update({
      where: { id: c.id },
      data: { sweepEnabled: enabled, sweepWalletId: walletId || null, sweepChannelId: channelId || null, sweepTimes: times.join(','), sweepMinAmount: minAmount, sweepKeepAmount: keepAmount, sweepLastSlot: nowSlot },
    });
    return { ...(await this.settings()), message: enabled ? `Automatic withdrawals on at ${times.join(', ')}.` : 'Automatic withdrawals are off.' };
  }

  /** Every minute: run the latest scheduled time that has passed and hasn't been handled. */
  private async tick() {
    try {
      const c: any = await this.prisma.company.findFirst();
      if (!c?.sweepEnabled) return;
      const now = kampalaNow();
      const today = now.slice(0, 10);
      const hhmm = now.slice(11, 16);
      const due = this.parseTimes(c.sweepTimes).filter((t) => t <= hhmm).pop();
      if (!due) return;
      const slot = `${today} ${due}`;
      if (c.sweepLastSlot && c.sweepLastSlot >= slot) return;
      // Claim the slot (safe with several servers)
      const claimed = await this.prisma.company.updateMany({
        where: { id: c.id, OR: [{ sweepLastSlot: null }, { sweepLastSlot: { lt: slot } }] },
        data: { sweepLastSlot: slot },
      });
      if (!claimed.count) return;
      const result = await this.run(c, true);
      await this.prisma.company.update({ where: { id: c.id }, data: { sweepLastResult: `${slot}: ${result}` } });
    } catch (err) {
      this.logger.error(`Automatic withdrawal failed: ${(err as Error).message}`);
    }
  }

  /** Works out the amount from the wallet's own balance and sends it. Returns a one-line result. */
  private async run(c: any, automatic: boolean): Promise<string> {
    if (!c.sweepWalletId || !c.sweepChannelId) return 'Not set up (choose a wallet and a channel).';
    const q = (await this.payouts.quote(c.sweepWalletId, c.sweepChannelId)).data;
    const amount = Math.floor((q.maxAmount - num(c.sweepKeepAmount)) / 100) * 100; // round down to 100s
    const min = Math.max(num(c.sweepMinAmount), q.type === 'BANK_TRANSFER' ? BANK_MIN : 500);
    if (amount < min) return `Skipped: UGX ${Math.max(0, amount).toLocaleString()} available after fees is below the minimum of UGX ${min.toLocaleString()}.`;
    try {
      const res = await this.payouts.withdraw(
        { walletId: c.sweepWalletId, channelId: c.sweepChannelId, amount, description: automatic ? 'Automatic withdrawal' : 'Withdrawal (run now)', scheduled: true },
        undefined,
      );
      const msg = `Sent UGX ${amount.toLocaleString()} to ${res.data?.channel?.name || 'channel'}.`;
      this.logger.log(msg);
      return msg;
    } catch (err) {
      return `Failed: ${(err as Error).message}`;
    }
  }

  /** "Run now" from Settings. */
  async runNow() {
    const c: any = await this.prisma.company.findFirst();
    if (!c) throw new NotFoundException('Company settings not found.');
    const result = await this.run(c, false);
    await this.prisma.company.update({ where: { id: c.id }, data: { sweepLastResult: `${kampalaNow().slice(0, 16).replace('T', ' ')} (run now): ${result}` } });
    if (result.startsWith('Failed') || result.startsWith('Not set up')) throw new BadRequestException(result);
    return { status: 200, data: { result }, message: result };
  }
}
