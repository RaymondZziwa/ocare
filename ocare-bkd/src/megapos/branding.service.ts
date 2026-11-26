import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';

/** Settings a pharmacy can change about its MegaPOS: name, look, contacts, receipts, reports. */
export interface BrandingInput {
  brandName?: string;
  name?: string; // pharmacy / business name
  tagline?: string;
  primaryColor?: string;
  accentColor?: string;
  email?: string;
  tel1?: string;
  tel2?: string;
  website?: string;
  address?: string;
  location?: string;
  mapUrl?: string;
  tinNumber?: string;
  receiptFooter?: string;
  ownerReportEmails?: string;
  ownerReportTime?: string;
  requireShift?: boolean;
}

export const DEFAULT_BRANDING = {
  brandName: 'MegaPOS',
  name: 'My Pharmacy',
  tagline: 'Pharmacy point of sale',
  primaryColor: '#0F3A89',
  accentColor: '#2F52A2',
  logo: null as string | null,
};

const HEX = /^#[0-9a-f]{6}$/i;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const clean = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

@Injectable()
export class BrandingService {
  constructor(private readonly prisma: PrismaService) {}

  /** The single settings row (created with defaults the first time). */
  async company() {
    const c = await this.prisma.company.findFirst();
    if (c) return c;
    return this.prisma.company.create({
      data: { name: DEFAULT_BRANDING.name, email: 'info@example.com', tel1: '', address: '' },
    });
  }

  /** What every screen needs to draw itself (public: the sign-in page uses it too). */
  async publicBranding() {
    const c: any = await this.company();
    return {
      status: 200,
      message: 'ok',
      data: {
        brandName: c.brandName || DEFAULT_BRANDING.brandName,
        name: c.name || DEFAULT_BRANDING.name,
        tagline: c.tagline || DEFAULT_BRANDING.tagline,
        primaryColor: HEX.test(c.primaryColor || '') ? c.primaryColor : DEFAULT_BRANDING.primaryColor,
        accentColor: HEX.test(c.accentColor || '') ? c.accentColor : DEFAULT_BRANDING.accentColor,
        logo: c.logo || null,
        email: c.email || '',
        tel1: c.tel1 || '',
        tel2: c.tel2 || '',
        website: c.website || '',
        address: c.address || '',
        location: c.location || '',
        mapUrl: c.mapUrl || '',
        tinNumber: c.tinNumber || '',
        receiptFooter: c.receiptFooter || 'Thank you for shopping with us. Get well soon!',
        requireShift: !!c.requireShift,
        momoServiceCharge: Number(c.momoServiceCharge ?? 1000),
        momoMarzRate: Number(process.env.MARZ_COLLECTION_RATE ?? 0.03),
        updatedAt: c.updatedAt,
      },
    };
  }

  /** Full settings for the admin page. */
  async settings() {
    const c: any = await this.company();
    const pub = (await this.publicBranding()).data;
    return {
      status: 200,
      message: 'ok',
      data: {
        ...pub,
        ownerReportEmails: c.ownerReportEmails || '',
        ownerReportTime: c.ownerReportTime || '21:00',
        ownerReportLastSent: c.ownerReportLastSent || null,
        requireShift: !!c.requireShift,
        momoServiceCharge: Number(c.momoServiceCharge ?? 1000),
        momoMarzRate: Number(process.env.MARZ_COLLECTION_RATE ?? 0.03),
        assistantEnabled: c.assistantEnabled !== false,
      },
    };
  }

  async update(input: BrandingInput) {
    const c = await this.company();
    const data: Record<string, unknown> = {};
    const text: Array<[keyof BrandingInput, number]> = [
      ['brandName', 40],
      ['name', 120],
      ['tagline', 120],
      ['email', 160],
      ['tel1', 40],
      ['tel2', 40],
      ['website', 200],
      ['address', 300],
      ['location', 300],
      ['mapUrl', 500],
      ['tinNumber', 40],
      ['receiptFooter', 500],
    ];
    for (const [k, max] of text) {
      const v = clean(input[k], max);
      if (v !== undefined) data[k] = v;
    }
    if (data.name === '') throw new BadRequestException('Enter the pharmacy name.');
    if (data.brandName === '') data.brandName = DEFAULT_BRANDING.brandName;
    for (const k of ['primaryColor', 'accentColor'] as const) {
      const v = clean(input[k], 7);
      if (v === undefined) continue;
      if (!HEX.test(v)) throw new BadRequestException('Colours must look like #0F3A89.');
      data[k] = v.toUpperCase();
    }
    if (input.ownerReportEmails !== undefined) {
      const list = String(input.ownerReportEmails)
        .split(/[,;\s]+/)
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);
      const bad = list.find((e) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
      if (bad) throw new BadRequestException(`"${bad}" is not a valid email address.`);
      if (list.length > 10) throw new BadRequestException('Up to 10 report recipients.');
      data.ownerReportEmails = list.join(', ');
    }
    if (input.ownerReportTime !== undefined) {
      if (!TIME.test(String(input.ownerReportTime))) throw new BadRequestException('Report time must look like 21:00.');
      data.ownerReportTime = input.ownerReportTime;
    }
    if (input.requireShift !== undefined) data.requireShift = !!input.requireShift;
    if ((input as any).assistantEnabled !== undefined) data.assistantEnabled = !!(input as any).assistantEnabled;
    await this.prisma.company.update({ where: { id: c.id }, data });
    return { ...(await this.settings()), message: 'Settings saved' };
  }

  async setLogo(path: string | null) {
    const c = await this.company();
    await this.prisma.company.update({ where: { id: c.id }, data: { logo: path } });
    return this.publicBranding();
  }
}
