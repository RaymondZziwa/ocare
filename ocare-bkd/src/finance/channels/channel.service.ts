import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { MarzClient, normaliseUgPhone } from 'src/mobile/marz.client';

type ChannelInput = {
  type?: 'BANK_TRANSFER' | 'MOBILE_MONEY';
  name?: string;
  phoneNumber?: string;
  bank?: string;
  accountNumber?: string;
};

/**
 * Withdraw channels: the business's own bank accounts and mobile money numbers that
 * money can be withdrawn to. A channel can only receive money once it is verified:
 *  - bank account: Marz confirms the account and returns the holder's name;
 *  - mobile money: a 6-digit code is sent by SMS to the number (and Marz shows the registered name).
 * Changing the number/account clears the verification.
 */
@Injectable()
export class ChannelService {
  private readonly logger = new Logger(ChannelService.name);
  private banksCache: { at: number; banks: Array<{ code: string; name: string; aliases?: string[] }> } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly marz: MarzClient,
  ) {}

  private clean(data: ChannelInput, type: 'BANK_TRANSFER' | 'MOBILE_MONEY') {
    const out: ChannelInput = { name: data.name?.trim() || undefined };
    if (type === 'MOBILE_MONEY') {
      if (data.phoneNumber !== undefined) out.phoneNumber = normaliseUgPhone(data.phoneNumber);
      out.bank = null as any;
      out.accountNumber = null as any;
    } else {
      if (data.bank !== undefined) out.bank = data.bank.trim();
      if (data.accountNumber !== undefined) {
        const acc = data.accountNumber.replace(/\s+/g, '');
        if (!/^[0-9A-Za-z-]{5,30}$/.test(acc)) throw new BadRequestException('Enter a valid bank account number.');
        out.accountNumber = acc;
      }
      out.phoneNumber = null as any;
    }
    return out;
  }

  async create(data: ChannelInput) {
    if (!data.type) throw new BadRequestException('Choose bank account or mobile money.');
    const fields = this.clean(data, data.type);
    if (data.type === 'MOBILE_MONEY' && !fields.phoneNumber) throw new BadRequestException('Enter the mobile money number.');
    if (data.type === 'BANK_TRANSFER' && (!fields.bank || !fields.accountNumber))
      throw new BadRequestException('Choose the bank and enter the account number.');
    const dup = await this.prisma.withdrawChannel.findFirst({
      where: data.type === 'MOBILE_MONEY' ? { phoneNumber: fields.phoneNumber } : { bank: fields.bank, accountNumber: fields.accountNumber },
    });
    if (dup) throw new BadRequestException(`This ${data.type === 'MOBILE_MONEY' ? 'number' : 'account'} is already saved as "${dup.name}".`);

    const channel = await this.prisma.withdrawChannel.create({
      data: { ...fields, type: data.type, name: fields.name || (data.type === 'MOBILE_MONEY' ? fields.phoneNumber! : fields.bank!) },
    });
    return { status: 200, data: channel, message: 'Channel saved. Verify it before withdrawing to it.' };
  }

  async findAll() {
    const channels = await this.prisma.withdrawChannel.findMany({ orderBy: { createdAt: 'desc' } });
    return { status: 200, data: channels, message: 'Channels fetched successfully' };
  }

  async update(id: string, data: ChannelInput) {
    const current = await this.prisma.withdrawChannel.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Channel not found.');
    const type = data.type || current.type;
    const fields = this.clean(data, type);
    const changed =
      type !== current.type ||
      (fields.phoneNumber !== undefined && fields.phoneNumber !== current.phoneNumber) ||
      (fields.bank !== undefined && fields.bank !== current.bank) ||
      (fields.accountNumber !== undefined && fields.accountNumber !== current.accountNumber);
    const channel = await this.prisma.withdrawChannel.update({
      where: { id },
      data: {
        type,
        ...fields,
        name: fields.name || current.name,
        ...(changed ? { isVerified: false, verifiedAt: null, accountName: null } : {}),
      },
    });
    return {
      status: 200,
      data: channel,
      message: changed ? 'Channel updated. The number/account changed, so verify it again.' : 'Channel updated.',
    };
  }

  async remove(id: string) {
    const used = await this.prisma.withdrawHistory.count({ where: { channelId: id } });
    if (used) throw new BadRequestException('Money has been withdrawn to this channel before, so it is kept for the records.');
    await this.prisma.channelVerificationCode.deleteMany({ where: { channelId: id } });
    const channel = await this.prisma.withdrawChannel.delete({ where: { id } });
    return { status: 200, data: channel, message: 'Channel deleted.' };
  }

  /** Banks Marz can send to (cached 6 hours). */
  async getSupportedBanks() {
    if (!this.banksCache || Date.now() - this.banksCache.at > 6 * 3600_000) {
      this.banksCache = { at: Date.now(), banks: await this.marz.banks() };
    }
    return { status: 200, data: this.banksCache.banks, message: 'Supported banks fetched successfully' };
  }

  /** Confirms a bank account with Marz and saves the account holder's name. */
  async validateBankAccountDetails(id: string) {
    const channel = await this.prisma.withdrawChannel.findUnique({ where: { id } });
    if (!channel) throw new NotFoundException('Channel not found.');
    if (channel.type !== 'BANK_TRANSFER' || !channel.bank || !channel.accountNumber)
      throw new BadRequestException('This channel is not a bank account.');
    const res = await this.marz.validateBankAccount(channel.bank, channel.accountNumber);
    if (!res.valid) {
      throw new BadRequestException(res.description ? `The bank did not confirm this account: ${res.description}` : 'The bank did not confirm this account. Check the bank and account number.');
    }
    const updated = await this.prisma.withdrawChannel.update({
      where: { id },
      data: { isVerified: true, verifiedAt: new Date(), accountName: res.accountName },
    });
    return { status: 200, data: updated, message: `Account verified${res.accountName ? `: ${res.accountName}` : ''}.` };
  }

  /** Registered name of a mobile money number, from Marz. */
  async lookupPhoneName(phone: string) {
    const phone256 = normaliseUgPhone(phone);
    try {
      const { name } = await this.marz.verifyPhone(phone256);
      return { status: 200, data: { phone: phone256, name }, message: name ? `Registered to ${name}` : 'Name not available' };
    } catch (err) {
      return { status: 200, data: { phone: phone256, name: null }, message: (err as Error).message };
    }
  }

  async sendMobileMoneyVerificationCode(id: string) {
    const channel = await this.prisma.withdrawChannel.findUnique({ where: { id } });
    if (!channel) throw new NotFoundException('Channel not found.');
    if (channel.type !== 'MOBILE_MONEY' || !channel.phoneNumber) throw new BadRequestException('This channel is not a mobile money number.');

    const recent = await this.prisma.channelVerificationCode.findFirst({ where: { channelId: id }, orderBy: { createdAt: 'desc' } });
    if (recent && Date.now() - recent.createdAt.getTime() < 45_000) throw new BadRequestException('A code was just sent. Wait a minute before asking again.');

    const smsUrl = this.config.get<string>('SMS_URL');
    const smsSecret = this.config.get<string>('SMS_SECRET');
    if (!smsUrl || !smsSecret) throw new BadRequestException('SMS is not set up (SMS_URL / SMS_SECRET), so codes cannot be sent.');

    const code = String(randomInt(100000, 1000000));
    const res = await fetch(`${smsUrl.replace(/\/+$/, '')}/sms/send`, {
      method: 'POST',
      headers: { 'api-key': smsSecret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipients: channel.phoneNumber, message: `Your withdraw channel verification code is ${code}. It expires in 10 minutes.` }),
      signal: AbortSignal.timeout(20_000),
    }).catch((e: Error) => {
      this.logger.error(`SMS send failed: ${e.message}`);
      return null;
    });
    if (!res || !res.ok) throw new BadRequestException('The SMS could not be sent. Try again in a moment.');

    await this.prisma.channelVerificationCode.deleteMany({ where: { channelId: id } });
    await this.prisma.channelVerificationCode.create({ data: { channelId: id, code, expiresAt: new Date(Date.now() + 10 * 60_000) } });

    // Show the registered name alongside, so staff can confirm it's the right number
    let name: string | null = null;
    try {
      name = (await this.marz.verifyPhone(channel.phoneNumber)).name;
      if (name) await this.prisma.withdrawChannel.update({ where: { id }, data: { accountName: name } });
    } catch {
      /* optional */
    }
    return { status: 200, data: { accountName: name }, message: `Code sent to ${channel.phoneNumber}.` };
  }

  async validateMobileMoneyVerificationCode(channelId: string, code: string) {
    const record = await this.prisma.channelVerificationCode.findFirst({
      where: { channelId, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!record || String(code || '').trim() !== record.code) throw new BadRequestException('Wrong or expired code.');
    await this.prisma.channelVerificationCode.deleteMany({ where: { channelId } });
    const channel = await this.prisma.withdrawChannel.update({ where: { id: channelId }, data: { isVerified: true, verifiedAt: new Date() } });
    return { status: 200, data: channel, message: 'Number verified.' };
  }
}
