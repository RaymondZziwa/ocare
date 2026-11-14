import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { PushService } from './push.service';
import { OrderMailService } from './order-mail.service';

const DAY = 24 * 3600_000;
/** First reminder this long before the refill is due */
const REMIND_BEFORE_MS = 2 * DAY;
/** One follow-up if they still haven't reordered this long after the due date */
const FOLLOW_UP_AFTER_MS = 3 * DAY;
/** How often the reminder job runs */
const JOB_EVERY_MS = 60 * 60_000;
const MIN_INTERVAL = 3;
const MAX_INTERVAL = 365;

/** Kampala hour (UTC+3), used to only send reminders 8am–8pm. */
const kampalaHour = () => (new Date().getUTCHours() + 3) % 24;

/**
 * Refill reminders for regular medicines. The customer picks a medicine and how
 * often they run out; we nudge them (push + email) shortly before it's due, and
 * ordering that medicine again moves the next reminder forward automatically.
 */
@Injectable()
export class RefillsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RefillsService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
    private readonly mail: OrderMailService,
  ) {}

  onModuleInit() {
    if (process.env.REFILL_REMINDERS_DISABLED === 'true') return;
    // First run a minute after boot, then hourly
    setTimeout(() => void this.runDueReminders(), 60_000).unref?.();
    this.timer = setInterval(() => void this.runDueReminders(), JOB_EVERY_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private present(r: any, stock?: Map<string, number>) {
    const now = Date.now();
    const due = new Date(r.nextDueAt).getTime();
    return {
      id: r.id,
      quantity: r.quantity,
      intervalDays: r.intervalDays,
      nextDueAt: r.nextDueAt,
      daysUntilDue: Math.ceil((due - now) / DAY),
      active: r.active,
      notes: r.notes,
      lastNotifiedAt: r.lastNotifiedAt,
      createdAt: r.createdAt,
      item: r.item
        ? {
            id: r.item.id,
            name: r.item.name,
            image: r.item.image,
            price: Number(r.item.sellingPrice),
            requiresPrescription: !!r.item.requiresPrescription,
            unitId: r.item.unitId,
            inStock: stock ? (stock.get(r.item.id) || 0) > 0 : undefined,
            stock: stock ? stock.get(r.item.id) || 0 : undefined,
          }
        : null,
    };
  }

  private itemSelect = {
    id: true,
    name: true,
    image: true,
    sellingPrice: true,
    requiresPrescription: true,
    unitId: true,
  } as const;

  private async appStock(itemIds: string[]) {
    const store = await this.prisma.store.findFirst({ where: { isForAppSales: true }, select: { id: true } });
    if (!store || !itemIds.length) return new Map<string, number>();
    const inv = await this.prisma.productInventory.groupBy({
      by: ['itemId'],
      where: { storeId: store.id, itemId: { in: itemIds } },
      _sum: { qty: true },
    });
    return new Map<string, number>(inv.map((r: any) => [r.itemId, Number(r._sum?.qty || 0)]));
  }

  async list(clientId: string) {
    const rows = await this.prisma.refillReminder.findMany({
      where: { clientId },
      include: { item: { select: this.itemSelect } },
      orderBy: [{ active: 'desc' }, { nextDueAt: 'asc' }],
    });
    const stock = await this.appStock(rows.map((r: any) => r.itemId));
    return { status: 200, message: 'ok', data: rows.map((r: any) => this.present(r, stock)) };
  }

  private validInterval(days: unknown) {
    const n = Math.round(Number(days));
    if (!Number.isFinite(n) || n < MIN_INTERVAL || n > MAX_INTERVAL) {
      throw new BadRequestException(`Choose how often you need it (every ${MIN_INTERVAL} to ${MAX_INTERVAL} days).`);
    }
    return n;
  }

  private validQty(q: unknown) {
    if (q == null || q === '') return 1;
    const n = Math.round(Number(q));
    if (!Number.isFinite(n) || n < 1 || n > 100) throw new BadRequestException('Quantity must be between 1 and 100.');
    return n;
  }

  /** Create (or replace) the reminder for a medicine. */
  async upsert(
    clientId: string,
    dto: { itemId: string; intervalDays: number; quantity?: number; startDate?: string; notes?: string },
  ) {
    if (!dto?.itemId) throw new BadRequestException('Choose a medicine.');
    const item = await this.prisma.item.findUnique({ where: { id: dto.itemId }, select: { id: true, name: true } });
    if (!item) throw new NotFoundException('That medicine is no longer available.');
    const intervalDays = this.validInterval(dto.intervalDays);
    const quantity = this.validQty(dto.quantity);
    // "startDate" = when they last bought / started the pack; due = start + interval
    const start = dto.startDate ? new Date(dto.startDate) : new Date();
    if (Number.isNaN(start.getTime())) throw new BadRequestException('Invalid start date.');
    let nextDueAt = new Date(start.getTime() + intervalDays * DAY);
    if (nextDueAt.getTime() < Date.now()) nextDueAt = new Date(Date.now() + DAY);
    const notes = dto.notes?.toString().trim().slice(0, 200) || null;

    const saved = await this.prisma.refillReminder.upsert({
      where: { clientId_itemId: { clientId, itemId: item.id } },
      create: { clientId, itemId: item.id, intervalDays, quantity, nextDueAt, notes, active: true },
      update: { intervalDays, quantity, nextDueAt, notes, active: true, lastNotifiedAt: null },
      include: { item: { select: this.itemSelect } },
    });
    return {
      status: 200,
      message: `We'll remind you to refill ${item.name} every ${intervalDays} days.`,
      data: this.present(saved),
    };
  }

  private async own(clientId: string, id: string) {
    const r = await this.prisma.refillReminder.findUnique({ where: { id } });
    if (!r || r.clientId !== clientId) throw new NotFoundException('Reminder not found.');
    return r;
  }

  async update(
    clientId: string,
    id: string,
    dto: { intervalDays?: number; quantity?: number; active?: boolean; notes?: string; snoozeDays?: number; nextDueAt?: string },
  ) {
    const r = await this.own(clientId, id);
    const data: any = {};
    if (dto.intervalDays != null) data.intervalDays = this.validInterval(dto.intervalDays);
    if (dto.quantity != null) data.quantity = this.validQty(dto.quantity);
    if (dto.notes !== undefined) data.notes = dto.notes?.toString().trim().slice(0, 200) || null;
    if (dto.active != null) {
      data.active = !!dto.active;
      if (data.active && new Date(r.nextDueAt).getTime() < Date.now()) {
        data.nextDueAt = new Date(Date.now() + (data.intervalDays || r.intervalDays) * DAY);
        data.lastNotifiedAt = null;
      }
    }
    if (dto.snoozeDays != null) {
      const d = Math.round(Number(dto.snoozeDays));
      if (!Number.isFinite(d) || d < 1 || d > 60) throw new BadRequestException('Snooze for 1 to 60 days.');
      data.nextDueAt = new Date(Math.max(Date.now(), new Date(r.nextDueAt).getTime()) + d * DAY);
      data.lastNotifiedAt = null;
    }
    if (dto.nextDueAt) {
      const d = new Date(dto.nextDueAt);
      if (Number.isNaN(d.getTime())) throw new BadRequestException('Invalid date.');
      data.nextDueAt = d;
      data.lastNotifiedAt = null;
    }
    const saved = await this.prisma.refillReminder.update({ where: { id }, data, include: { item: { select: this.itemSelect } } });
    return { status: 200, message: 'Reminder updated', data: this.present(saved) };
  }

  async remove(clientId: string, id: string) {
    await this.own(clientId, id);
    await this.prisma.refillReminder.delete({ where: { id } });
    return { status: 200, message: 'Reminder removed' };
  }

  /** Called after an order is placed: reordering a reminded medicine restarts its countdown. */
  async onItemsOrdered(clientId: string, itemIds: string[]) {
    try {
      if (!itemIds.length) return;
      const rows = await this.prisma.refillReminder.findMany({
        where: { clientId, itemId: { in: itemIds }, active: true },
        select: { id: true, intervalDays: true },
      });
      await Promise.all(
        rows.map((r: { id: string; intervalDays: number }) =>
          this.prisma.refillReminder.update({
            where: { id: r.id },
            data: { nextDueAt: new Date(Date.now() + r.intervalDays * DAY), lastNotifiedAt: null },
          }),
        ),
      );
    } catch (err) {
      this.logger.warn(`Could not move refill reminders: ${(err as Error).message}`);
    }
  }

  /** Hourly job: sends "refill due" and one "still need it?" follow-up. */
  async runDueReminders() {
    if (this.running) return;
    const hour = kampalaHour();
    if (hour < 8 || hour >= 20) return; // don't wake people up
    this.running = true;
    try {
      const now = Date.now();
      const candidates = await this.prisma.refillReminder.findMany({
        where: { active: true, nextDueAt: { lte: new Date(now + REMIND_BEFORE_MS) }, client: { deletedAt: null } },
        include: { item: { select: { id: true, name: true } } },
        take: 500,
      });
      let sent = 0;
      for (const r of candidates as any[]) {
        const due = new Date(r.nextDueAt).getTime();
        const last = r.lastNotifiedAt ? new Date(r.lastNotifiedAt).getTime() : 0;
        const firstDue = last < due - REMIND_BEFORE_MS;
        const followUpDue = now >= due + FOLLOW_UP_AFTER_MS && last < due + FOLLOW_UP_AFTER_MS;
        if (!firstDue && !followUpDue) continue;

        // Claim it (safe if more than one server runs the job)
        const claimed = await this.prisma.refillReminder.updateMany({
          where: { id: r.id, lastNotifiedAt: r.lastNotifiedAt },
          data: { lastNotifiedAt: new Date() },
        });
        if (!claimed.count) continue;

        const name = r.item?.name || 'your medicine';
        const daysLeft = Math.ceil((due - now) / DAY);
        const followUp = !firstDue && followUpDue;
        const title = followUp ? `Still need ${name}?` : daysLeft > 0 ? `Time to refill ${name}` : `${name} refill is due`;
        const body = followUp
          ? `Your ${name} refill was due ${Math.abs(daysLeft)} days ago. Reorder in a tap so you don't run out.`
          : daysLeft > 0
            ? `You'll run out in about ${daysLeft} day${daysLeft === 1 ? '' : 's'}. Reorder now and we'll deliver.`
            : `Your ${name} refill is due today. Reorder now and we'll deliver.`;

        await this.push.notifyClient(r.clientId, { title, body, route: '/refills', data: { type: 'refill', reminderId: r.id } });
        if (!followUp) {
          void this.mail.notice(r.clientId, {
            subject: title,
            headline: title,
            body: `${body}${r.notes ? ` Note: ${r.notes}` : ''}`,
            buttonLabel: 'Reorder in the app',
            path: '/refills',
          });
        }
        sent++;
      }
      if (sent) this.logger.log(`Sent ${sent} refill reminder(s)`);
    } catch (err) {
      this.logger.error(`Refill reminder job failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
