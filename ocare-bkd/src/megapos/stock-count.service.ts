import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { changeBatchStock, num } from './stock-helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Stock counts done on a phone: staff scan barcodes (or search) and enter how many they
 * see, per batch. Counting is "blind" — counters don't see what the system expects.
 * A manager then reviews the differences and applies them as stock adjustments.
 */
@Injectable()
export class StockCountService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: { storeId?: string; status?: string }) {
    const rows = await this.prisma.stockCount.findMany({
      where: { ...(q.storeId ? { storeId: q.storeId } : {}), ...(q.status ? { status: q.status as any } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { _count: { select: { lines: true } } },
    });
    const stores = await this.prisma.store.findMany({ where: { id: { in: [...new Set(rows.map((r: any) => r.storeId))] } }, select: { id: true, name: true } });
    const name = new Map(stores.map((s: any) => [s.id, s.name]));
    return { status: 200, message: 'ok', data: rows.map((r: any) => ({ ...r, storeName: name.get(r.storeId) || '', lineCount: r._count.lines })) };
  }

  async create(dto: { storeId: string; name?: string; notes?: string }, staffId?: string) {
    const store = await this.prisma.store.findUnique({ where: { id: dto.storeId } });
    if (!store) throw new NotFoundException('Choose the store to count.');
    const open = await this.prisma.stockCount.findFirst({ where: { storeId: dto.storeId, status: 'OPEN' } });
    if (open) return { status: 200, data: open, message: `Continuing the open count "${open.name}".` };
    const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
    const c = await this.prisma.stockCount.create({
      data: { storeId: dto.storeId, name: dto.name?.trim() || `${store.name} count ${today}`, notes: dto.notes || null, createdBy: staffId || null },
    });
    return { status: 200, data: c, message: 'Count started.' };
  }

  private async getOpen(id: string) {
    const c = await this.prisma.stockCount.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Count not found.');
    if (c.status !== 'OPEN') throw new BadRequestException('This count is already finished.');
    return c;
  }

  /** What a scanned code (or typed name/SKU) is, and which batches of it this store holds. */
  async lookup(id: string, code: string) {
    const c = await this.getOpen(id);
    const term = String(code || '').trim();
    if (!term) throw new BadRequestException('Scan or type something.');

    let packFactor = 1;
    let packName: string | null = null;
    let batchHit: any = await this.prisma.batch.findFirst({ where: { barcode: term }, select: { id: true, itemId: true } });
    let itemIds: string[] = batchHit ? [batchHit.itemId] : [];
    if (!itemIds.length) {
      const pack = await this.prisma.itemPack.findFirst({ where: { barcode: term }, select: { itemId: true, factor: true, name: true } });
      if (pack) {
        itemIds = [pack.itemId];
        packFactor = num(pack.factor) || 1;
        packName = pack.name;
      }
    }
    if (!itemIds.length) {
      const items = await this.prisma.item.findMany({
        where: { OR: [{ barcode: term }, { sku: term }, { name: { contains: term } }, { genericName: { contains: term } }] },
        select: { id: true },
        take: 10,
      });
      itemIds = items.map((i: any) => i.id);
    }
    if (!itemIds.length) return { status: 200, message: 'Nothing found for that code.', data: { items: [] } };

    const items = await this.prisma.item.findMany({
      where: { id: { in: itemIds } },
      select: {
        id: true,
        name: true,
        sku: true,
        unit: { select: { name: true } },
        batches: {
          // batches this store holds, plus any batch with the scanned barcode (it may be new here)
          where: { OR: [{ batchInventories: { some: { storeId: c.storeId } } }, ...(batchHit ? [{ id: batchHit.id }] : [])] },
          select: { id: true, number: true, expiryDate: true },
          orderBy: { expiryDate: 'asc' },
        },
      },
    });
    const lines = await this.prisma.stockCountLine.findMany({ where: { countId: id, itemId: { in: itemIds } }, select: { batchId: true, counted: true } });
    const counted = new Map(lines.map((l: any) => [l.batchId, l.counted]));
    return {
      status: 200,
      message: 'ok',
      data: {
        packFactor,
        packName,
        scannedBatchId: batchHit?.id || null,
        items: items.map((it: any) => ({
          id: it.id,
          name: it.name,
          sku: it.sku,
          unit: it.unit?.name,
          batches: it.batches.map((b: any) => ({ id: b.id, number: b.number, expiryDate: b.expiryDate, counted: counted.get(b.id) ?? null })),
        })),
      },
    };
  }

  /** Records a count for a batch. mode "add" adds to what was already counted (repeat scans); "set" replaces it. */
  async record(id: string, dto: { batchId: string; quantity: number; mode?: 'add' | 'set' }, staffId?: string) {
    await this.getOpen(id);
    const qty = num(dto.quantity);
    if (!Number.isFinite(qty) || qty < 0) throw new BadRequestException('Enter a valid quantity.');
    const batch = await this.prisma.batch.findUnique({ where: { id: dto.batchId }, select: { id: true, itemId: true, number: true, item: { select: { name: true } } } });
    if (!batch) throw new NotFoundException('Batch not found.');
    const existing = await this.prisma.stockCountLine.findUnique({ where: { countId_batchId: { countId: id, batchId: dto.batchId } } });
    const value = dto.mode === 'add' ? num(existing?.counted) + qty : qty;
    const line = existing
      ? await this.prisma.stockCountLine.update({ where: { id: existing.id }, data: { counted: value, countedBy: staffId || existing.countedBy } })
      : await this.prisma.stockCountLine.create({ data: { countId: id, batchId: dto.batchId, itemId: batch.itemId, counted: value, countedBy: staffId || null } });
    return { status: 200, data: line, message: `${batch.item.name} (${batch.number}): ${value}` };
  }

  async removeLine(id: string, batchId: string) {
    await this.getOpen(id);
    await this.prisma.stockCountLine.deleteMany({ where: { countId: id, batchId } });
    return { status: 200, data: null, message: 'Removed from the count.' };
  }

  /**
   * Counted vs system, for the manager. With full=true every batch the store holds is
   * included, and those not counted are treated as 0 (a full count).
   */
  async review(id: string, full = false) {
    const c = await this.prisma.stockCount.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Count not found.');
    const lines: any[] = await this.prisma.stockCountLine.findMany({
      where: { countId: id },
      include: { batch: { select: { number: true, expiryDate: true, buyingPrice: true, item: { select: { name: true, sku: true } } } } },
      orderBy: { updatedAt: 'desc' },
    });
    const inv = await this.prisma.batchInventory.findMany({
      where: { storeId: c.storeId, ...(full ? {} : { batchId: { in: lines.map((l) => l.batchId) } }) },
      include: { batch: { select: { id: true, itemId: true, number: true, expiryDate: true, buyingPrice: true, item: { select: { name: true, sku: true } } } } },
    });
    const sys = new Map(inv.map((i: any) => [i.batchId, i]));
    const rows: any[] = lines.map((l) => {
      const system = c.status === 'COMPLETED' && l.systemQty != null ? num(l.systemQty) : num(sys.get(l.batchId)?.quantity);
      return {
        batchId: l.batchId,
        itemId: l.itemId,
        itemName: l.batch.item.name,
        sku: l.batch.item.sku,
        batchNumber: l.batch.number,
        expiryDate: l.batch.expiryDate,
        counted: num(l.counted),
        system,
        difference: num(l.counted) - system,
        valueDifference: Math.round((num(l.counted) - system) * num(l.batch.buyingPrice)),
        uncounted: false,
      };
    });
    if (full && c.status === 'OPEN') {
      const countedIds = new Set(lines.map((l) => l.batchId));
      for (const i of inv as any[]) {
        if (countedIds.has(i.batchId) || num(i.quantity) === 0) continue;
        rows.push({
          batchId: i.batchId,
          itemId: i.batch.itemId,
          itemName: i.batch.item.name,
          sku: i.batch.item.sku,
          batchNumber: i.batch.number,
          expiryDate: i.batch.expiryDate,
          counted: 0,
          system: num(i.quantity),
          difference: -num(i.quantity),
          valueDifference: -Math.round(num(i.quantity) * num(i.batch.buyingPrice)),
          uncounted: true,
        });
      }
    }
    rows.sort((a, b) => Math.abs(b.valueDifference) - Math.abs(a.valueDifference));
    const diff = rows.filter((r) => r.difference !== 0);
    return {
      status: 200,
      message: 'ok',
      data: {
        count: c,
        rows,
        totals: {
          lines: rows.length,
          matching: rows.length - diff.length,
          short: diff.filter((r) => r.difference < 0).length,
          over: diff.filter((r) => r.difference > 0).length,
          valueShort: diff.filter((r) => r.difference < 0).reduce((a, r) => a + r.valueDifference, 0),
          valueOver: diff.filter((r) => r.difference > 0).reduce((a, r) => a + r.valueDifference, 0),
        },
      },
    };
  }

  /** Applies the counted quantities to stock and closes the count. */
  async complete(id: string, staffId: string, full = false) {
    const review = (await this.review(id, full)).data;
    if (review.count.status !== 'OPEN') throw new BadRequestException('This count is already finished.');
    if (!review.rows.length) throw new BadRequestException('Nothing has been counted yet.');
    const c = review.count;
    let changed = 0;
    await this.prisma.$transaction(
      async (tx: any) => {
        const claimed = await tx.stockCount.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'COMPLETED', completedAt: new Date(), completedBy: staffId } });
        if (!claimed.count) throw new BadRequestException('This count was just finished by someone else.');
        for (const r of review.rows) {
          // keep what the system said at this moment, for the record
          await tx.stockCountLine.upsert({
            where: { countId_batchId: { countId: id, batchId: r.batchId } },
            create: { countId: id, batchId: r.batchId, itemId: r.itemId, counted: 0, systemQty: r.system },
            update: { systemQty: r.system },
          });
          if (r.difference === 0) continue;
          await changeBatchStock(tx, {
            storeId: c.storeId,
            batchId: r.batchId,
            set: r.counted,
            employeeId: staffId,
            source: 'Stock Count',
            description: `${c.name}: counted ${r.counted}, system had ${r.system}`,
          });
          changed++;
        }
        await tx.stockCount.update({ where: { id }, data: { summary: { ...review.totals, adjusted: changed, full } } });
      },
      { timeout: 120_000 },
    );
    return { status: 200, data: { adjusted: changed, ...review.totals }, message: `Count finished. ${changed} batch(es) adjusted to what was counted.` };
  }

  async cancel(id: string) {
    const res = await this.prisma.stockCount.updateMany({ where: { id, status: 'OPEN' }, data: { status: 'CANCELLED' } });
    if (!res.count) throw new BadRequestException('Only open counts can be cancelled.');
    return { status: 200, data: { id }, message: 'Count cancelled. Stock was not changed.' };
  }
}
