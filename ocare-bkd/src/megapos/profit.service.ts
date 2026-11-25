import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { kampalaHour, num } from './stock-helpers';

/* eslint-disable @typescript-eslint/no-explicit-any */

type Bucket = { key: string; name: string; revenue: number; cost: number; qty: number; sales: Set<string> };

/**
 * Gross profit from till sales: revenue (what the customer paid for each line, after
 * discounts) minus cost (quantity × the batch's buying price). Grouped by product,
 * category, cashier, store and hour of day, plus dead stock.
 */
@Injectable()
export class ProfitService {
  constructor(private readonly prisma: PrismaService) {}

  private range(from?: string, to?: string) {
    const now = new Date();
    const f = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : new Date(now.getTime() + 3 * 3600_000 - 29 * 86400_000).toISOString().slice(0, 10);
    const t = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : new Date(now.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
    return { from: f, to: t, gte: new Date(`${f}T00:00:00+03:00`), lt: new Date(new Date(`${t}T00:00:00+03:00`).getTime() + 86400_000) };
  }

  async report(q: { from?: string; to?: string; storeId?: string; deadDays?: number }) {
    const r = this.range(q.from, q.to);
    const where: any = {
      sale: { createdAt: { gte: r.gte, lt: r.lt }, status: { notIn: ['CANCELLED', 'FAILED', 'AWAITING_PAYMENT'] }, ...(q.storeId ? { storeId: q.storeId } : {}) },
    };

    const byItem = new Map<string, Bucket>();
    const byCategory = new Map<string, Bucket>();
    const byCashier = new Map<string, Bucket>();
    const byStore = new Map<string, Bucket>();
    const byHour = new Map<string, Bucket>();
    const byDay = new Map<string, Bucket>();
    const add = (m: Map<string, Bucket>, key: string, name: string, rev: number, cost: number, qty: number, saleId: string) => {
      let b = m.get(key);
      if (!b) m.set(key, (b = { key, name, revenue: 0, cost: 0, qty: 0, sales: new Set() }));
      b.revenue += rev;
      b.cost += cost;
      b.qty += qty;
      b.sales.add(saleId);
    };

    let missingCost = 0;
    let cursor: string | undefined;
    // Page through the lines so a busy month doesn't load everything at once
    for (;;) {
      const lines: any[] = await this.prisma.saleItem.findMany({
        where,
        take: 5000,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        orderBy: { id: 'asc' },
        select: {
          id: true,
          quantity: true,
          total: true,
          item: { select: { id: true, name: true, category: { select: { id: true, name: true } } } },
          batch: { select: { buyingPrice: true } },
          sale: {
            select: {
              id: true,
              createdAt: true,
              store: { select: { id: true, name: true } },
              employee: { select: { id: true, firstName: true, lastName: true } },
            },
          },
        },
      });
      if (!lines.length) break;
      for (const l of lines) {
        const rev = num(l.total);
        const unitCost = num(l.batch?.buyingPrice);
        if (!unitCost) missingCost++;
        const cost = unitCost * num(l.quantity);
        const qty = num(l.quantity);
        const sid = l.sale.id;
        add(byItem, l.item.id, l.item.name, rev, cost, qty, sid);
        add(byCategory, l.item.category?.id || 'none', l.item.category?.name || 'Uncategorised', rev, cost, qty, sid);
        const emp = l.sale.employee;
        add(byCashier, emp?.id || 'none', emp ? `${emp.firstName} ${emp.lastName}`.trim() : 'Unknown', rev, cost, qty, sid);
        add(byStore, l.sale.store.id, l.sale.store.name, rev, cost, qty, sid);
        const h = kampalaHour(l.sale.createdAt);
        add(byHour, String(h).padStart(2, '0'), `${String(h).padStart(2, '0')}:00`, rev, cost, qty, sid);
        const d = new Date(l.sale.createdAt.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
        add(byDay, d, d, rev, cost, qty, sid);
      }
      cursor = lines[lines.length - 1].id;
      if (lines.length < 5000) break;
    }

    const out = (m: Map<string, Bucket>, sort: 'profit' | 'key' = 'profit') =>
      [...m.values()]
        .map((b) => ({
          key: b.key,
          name: b.name,
          revenue: Math.round(b.revenue),
          cost: Math.round(b.cost),
          profit: Math.round(b.revenue - b.cost),
          margin: b.revenue ? Math.round(((b.revenue - b.cost) / b.revenue) * 1000) / 10 : 0,
          qty: Math.round(b.qty * 100) / 100,
          sales: b.sales.size,
        }))
        .sort((a, b) => (sort === 'key' ? a.key.localeCompare(b.key) : b.profit - a.profit));

    const items = out(byItem);
    const revenue = items.reduce((a, x) => a + x.revenue, 0);
    const cost = items.reduce((a, x) => a + x.cost, 0);
    const salesCount = new Set([...byStore.values()].flatMap((b) => [...b.sales])).size;

    return {
      status: 200,
      message: 'ok',
      data: {
        from: r.from,
        to: r.to,
        totals: {
          revenue,
          cost,
          profit: revenue - cost,
          margin: revenue ? Math.round(((revenue - cost) / revenue) * 1000) / 10 : 0,
          sales: salesCount,
          linesWithoutCost: missingCost,
        },
        items,
        lowMargin: items.filter((x) => x.revenue > 0 && x.margin < 10).sort((a, b) => a.margin - b.margin).slice(0, 30),
        categories: out(byCategory),
        cashiers: out(byCashier),
        stores: out(byStore),
        hours: out(byHour, 'key'),
        days: out(byDay, 'key'),
        deadStock: await this.deadStock({ storeId: q.storeId, days: q.deadDays }),
      },
    };
  }

  /** Items in stock that haven't sold for `days` days (default 60), with the money tied up at cost. */
  async deadStock(q: { storeId?: string; days?: number }) {
    const days = Math.min(365, Math.max(14, Number(q.days) || 60));
    const since = new Date(Date.now() - days * 86400_000);
    const inv: any[] = await this.prisma.batchInventory.findMany({
      where: { quantity: { gt: 0 }, ...(q.storeId ? { storeId: q.storeId } : {}) },
      select: {
        quantity: true,
        store: { select: { name: true } },
        batch: { select: { buyingPrice: true, expiryDate: true, item: { select: { id: true, name: true, sku: true } } } },
      },
    });
    const sold = await this.prisma.saleItem.groupBy({
      by: ['itemId'],
      where: { createdAt: { gte: since }, ...(q.storeId ? { sale: { storeId: q.storeId } } : {}) },
      _sum: { quantity: true },
    });
    const soldSet = new Set(sold.map((s: any) => s.itemId));
    const map = new Map<string, any>();
    for (const r of inv) {
      const it = r.batch.item;
      if (soldSet.has(it.id)) continue;
      const row = map.get(it.id) || { itemId: it.id, name: it.name, sku: it.sku, qty: 0, value: 0, stores: new Set<string>(), nearestExpiry: null as Date | null };
      row.qty += num(r.quantity);
      row.value += num(r.quantity) * num(r.batch.buyingPrice);
      row.stores.add(r.store.name);
      if (!row.nearestExpiry || r.batch.expiryDate < row.nearestExpiry) row.nearestExpiry = r.batch.expiryDate;
      map.set(it.id, row);
    }
    const lastSales = map.size
      ? await this.prisma.saleItem.groupBy({ by: ['itemId'], where: { itemId: { in: [...map.keys()] } }, _max: { createdAt: true } })
      : [];
    const last = new Map(lastSales.map((s: any) => [s.itemId, s._max.createdAt]));
    const rows = [...map.values()]
      .map((r) => ({ ...r, qty: Math.round(r.qty * 100) / 100, value: Math.round(r.value), stores: [...r.stores], lastSold: last.get(r.itemId) || null }))
      .sort((a, b) => b.value - a.value);
    return { days, totalValue: rows.reduce((a, r) => a + r.value, 0), count: rows.length, rows: rows.slice(0, 200) };
  }
}
