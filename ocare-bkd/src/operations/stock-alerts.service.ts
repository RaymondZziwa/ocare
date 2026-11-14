import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';

const DAY = 24 * 3600_000;
const COUNTED_APP_STATUSES = ['PENDING', 'PACKAGING', 'IN_DELIVERY', 'SUCCESSFUL'];

export interface StockAlertOptions {
  storeId?: string;
  /** Batches expiring within this many days are listed (default 90) */
  expiryDays?: number;
  /** Days a supplier takes to deliver (default 7) */
  leadDays?: number;
  /** Days of stock to hold after a delivery (default 30) */
  coverDays?: number;
  /** Sales history window used for the daily average (default 30) */
  historyDays?: number;
}

const num = (v: unknown) => (v == null ? 0 : Number(v));

/**
 * Expiring batches, low stock and reorder suggestions.
 * Quantities are in each item's base unit (the unit stock is counted in).
 */
@Injectable()
export class StockAlertsService {
  constructor(private readonly prisma: PrismaService) {}

  private opts(o: StockAlertOptions) {
    const clamp = (v: unknown, def: number, min: number, max: number) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= min ? Math.min(n, max) : def;
    };
    return {
      storeId: o.storeId || undefined,
      expiryDays: clamp(o.expiryDays, 90, 1, 730),
      leadDays: clamp(o.leadDays, 7, 0, 120),
      coverDays: clamp(o.coverDays, 30, 1, 365),
      historyDays: clamp(o.historyDays, 30, 7, 365),
    };
  }

  // ───────────── Expiry ─────────────

  async expiring(o: StockAlertOptions = {}) {
    const { storeId, expiryDays } = this.opts(o);
    const now = new Date();
    const horizon = new Date(now.getTime() + expiryDays * DAY);
    const rows = await this.prisma.batchInventory.findMany({
      where: { quantity: { gt: 0 }, ...(storeId ? { storeId } : {}), batch: { expiryDate: { lte: horizon } } },
      select: {
        id: true,
        quantity: true,
        store: { select: { id: true, name: true } },
        batch: {
          select: {
            id: true,
            number: true,
            expiryDate: true,
            buyingPrice: true,
            sellingPrice: true,
            item: { select: { id: true, name: true, unit: { select: { name: true } } } },
          },
        },
      },
      orderBy: { batch: { expiryDate: 'asc' } },
      take: 2000,
    });

    const list = rows.map((r: any) => {
      const exp = new Date(r.batch.expiryDate);
      const daysLeft = Math.ceil((exp.getTime() - now.getTime()) / DAY);
      const band = daysLeft <= 0 ? 'expired' : daysLeft <= 30 ? '30' : daysLeft <= 60 ? '60' : '90';
      return {
        id: r.id,
        itemId: r.batch.item.id,
        itemName: r.batch.item.name,
        unit: r.batch.item.unit?.name || '',
        batchId: r.batch.id,
        batchNumber: r.batch.number,
        expiryDate: exp.toISOString(),
        daysLeft,
        band,
        storeId: r.store.id,
        storeName: r.store.name,
        quantity: num(r.quantity),
        costValue: Math.round(num(r.quantity) * num(r.batch.buyingPrice)),
        retailValue: Math.round(num(r.quantity) * num(r.batch.sellingPrice)),
      };
    });

    const sum = (band: string) => {
      const l = list.filter((x) => x.band === band);
      return { count: l.length, costValue: l.reduce((a, x) => a + x.costValue, 0) };
    };
    return { summary: { expired: sum('expired'), within30: sum('30'), within60: sum('60'), within90: sum('90') }, rows: list };
  }

  // ───────────── Low stock + reorder ─────────────

  /** Units sold per item over the window: POS sales + app/web orders. */
  private async unitsSold(since: Date, storeId?: string) {
    const sold = new Map<string, number>();
    const add = (id: string | undefined, q: number) => {
      if (!id || !Number.isFinite(q) || q <= 0) return;
      sold.set(id, (sold.get(id) || 0) + q);
    };

    const pos = await this.prisma.saleItem.groupBy({
      by: ['itemId'],
      where: {
        createdAt: { gte: since },
        sale: { status: { notIn: ['CANCELLED', 'FAILED'] }, ...(storeId ? { storeId } : {}) },
      },
      _sum: { quantity: true },
    });
    pos.forEach((r: any) => add(r.itemId, num(r._sum?.quantity)));

    const orders = await this.prisma.sale.findMany({
      where: { createdAt: { gte: since }, saleStatus: { in: COUNTED_APP_STATUSES as any }, ...(storeId ? { storeId } : {}) },
      select: { items: true },
    });
    for (const o of orders) {
      const items = Array.isArray(o.items) ? (o.items as any[]) : [];
      for (const it of items) add(it?.id ?? it?.itemId, Number(it?.quantity ?? it?.qty));
    }
    return sold;
  }

  async reorder(o: StockAlertOptions = {}) {
    const { storeId, leadDays, coverDays, historyDays } = this.opts(o);
    const since = new Date(Date.now() - historyDays * DAY);

    const [items, inventories, sold] = await Promise.all([
      this.prisma.item.findMany({
        select: {
          id: true,
          name: true,
          alertStockLevel: true,
          unit: { select: { name: true } },
          category: { select: { name: true } },
        },
      }),
      this.prisma.productInventory.groupBy({
        by: ['itemId'],
        where: storeId ? { storeId } : {},
        _sum: { qty: true },
      }),
      this.unitsSold(since, storeId),
    ]);
    const stock = new Map<string, number>(inventories.map((r: any) => [r.itemId, num(r._sum?.qty)]));

    const rows = items
      .map((it: any) => {
        const current = stock.get(it.id) || 0;
        const alertLevel = num(it.alertStockLevel);
        const soldQty = sold.get(it.id) || 0;
        const avgDaily = soldQty / historyDays;
        const daysOfCover = avgDaily > 0 ? current / avgDaily : null;
        const reorderPoint = Math.max(alertLevel, Math.ceil(avgDaily * leadDays));
        const target = Math.max(alertLevel, Math.ceil(avgDaily * (leadDays + coverDays)));
        const isLow = alertLevel > 0 ? current <= alertLevel : false;
        const runningOut = avgDaily > 0 && (daysOfCover ?? Infinity) <= leadDays;
        const needsReorder = (isLow || runningOut || current <= reorderPoint) && (alertLevel > 0 || avgDaily > 0);
        const suggestedQty = needsReorder ? Math.max(0, Math.ceil(target - current)) : 0;
        const status = current <= 0 ? 'out' : isLow || runningOut ? 'low' : needsReorder ? 'reorder' : 'ok';
        return {
          itemId: it.id,
          itemName: it.name,
          category: it.category?.name || '',
          unit: it.unit?.name || '',
          current,
          alertLevel,
          soldInWindow: Math.round(soldQty * 100) / 100,
          avgDaily: Math.round(avgDaily * 100) / 100,
          daysOfCover: daysOfCover == null ? null : Math.floor(daysOfCover),
          reorderPoint,
          suggestedQty,
          status,
        };
      })
      .filter((r) => (r.alertLevel > 0 || r.avgDaily > 0) && r.status !== 'ok' && (r.suggestedQty > 0 || r.status === 'out'));

    // Last buying price + supplier, to estimate the order
    const ids = rows.map((r) => r.itemId);
    const lastBuys = ids.length
      ? await this.prisma.purchaseItem.findMany({
          where: { itemId: { in: ids } },
          orderBy: { createdAt: 'desc' },
          select: {
            itemId: true,
            buyingPrice: true,
            purchase: { select: { supplier: { select: { id: true, businessName: true, firstName: true, lastName: true } } } },
          },
          take: Math.min(ids.length * 5, 5000),
        })
      : [];
    const lastBuy = new Map<string, any>();
    for (const b of lastBuys) if (!lastBuy.has(b.itemId)) lastBuy.set(b.itemId, b);

    const order = { out: 0, low: 1, reorder: 2 } as Record<string, number>;
    const result = rows
      .map((r) => {
        const b = lastBuy.get(r.itemId);
        const sup = b?.purchase?.supplier;
        const unitCost = b ? num(b.buyingPrice) : null;
        return {
          ...r,
          lastUnitCost: unitCost,
          estimatedCost: unitCost != null ? Math.round(unitCost * r.suggestedQty) : null,
          supplierId: sup?.id || null,
          supplierName: sup ? sup.businessName || `${sup.firstName || ''} ${sup.lastName || ''}`.trim() : null,
        };
      })
      .sort((a, b) => order[a.status] - order[b.status] || (a.daysOfCover ?? 1e9) - (b.daysOfCover ?? 1e9) || b.avgDaily - a.avgDaily);

    return {
      settings: { leadDays, coverDays, historyDays },
      summary: {
        outOfStock: result.filter((r) => r.status === 'out').length,
        low: result.filter((r) => r.status === 'low').length,
        reorder: result.filter((r) => r.status === 'reorder').length,
        estimatedCost: result.reduce((a, r) => a + (r.estimatedCost || 0), 0),
      },
      rows: result,
    };
  }

  async all(o: StockAlertOptions = {}) {
    const [expiry, reorder] = await Promise.all([this.expiring(o), this.reorder(o)]);
    return { status: 200, message: 'Stock alerts', data: { expiry, reorder } };
  }

  /** Small counts for the dashboard card. */
  async summary(o: StockAlertOptions = {}) {
    const { expiry, reorder } = (await this.all(o)).data;
    return {
      status: 200,
      message: 'ok',
      data: {
        expired: expiry.summary.expired.count,
        expiringSoon: expiry.summary.within30.count + expiry.summary.within60.count + expiry.summary.within90.count,
        expiring30: expiry.summary.within30.count,
        expiredValue: expiry.summary.expired.costValue,
        outOfStock: reorder.summary.outOfStock,
        low: reorder.summary.low,
        reorder: reorder.summary.reorder,
        topExpiring: expiry.rows.filter((r) => r.band !== 'expired').slice(0, 5),
        topReorder: reorder.rows.slice(0, 5),
      },
    };
  }
}
