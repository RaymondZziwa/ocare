import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { kampalaDay } from './kampala-time';
import { cashOf, tendersOf, TENDER_LABEL } from 'src/megapos/tenders';

const num = (v: unknown) => (v == null ? 0 : Number(v));
const round = (n: number) => Math.round(n * 100) / 100;
const label = (m?: string | null) => {
  const s = (m || 'Other').trim();
  if (/^cash$/i.test(s)) return 'Cash';
  if (/pesapal/i.test(s)) return 'Pesapal (card / mobile money)';
  return s.charAt(0).toUpperCase() + s.slice(1);
};

type Bucket = { key: string; label: string; count: number; gross: number; discount: number; total: number };
const bump = (map: Map<string, Bucket>, key: string, lbl: string, gross: number, discount: number, total: number) => {
  const b = map.get(key) || { key, label: lbl, count: 0, gross: 0, discount: 0, total: 0 };
  b.count += 1;
  b.gross += gross;
  b.discount += discount;
  b.total += total;
  map.set(key, b);
};
const sorted = (m: Map<string, Bucket>) =>
  [...m.values()].map((b) => ({ ...b, gross: round(b.gross), discount: round(b.discount), total: round(b.total) })).sort((a, b) => b.total - a.total);

/** End-of-day cash-up per store: what was sold, how it was paid, and the cash count. */
@Injectable()
export class CloseOutService {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveStore(storeId?: string) {
    if (storeId) {
      const s = await this.prisma.store.findUnique({ where: { id: storeId }, select: { id: true, name: true } });
      if (!s) throw new NotFoundException('Store not found.');
      return s;
    }
    const stores = await this.prisma.store.findMany({
      where: { OR: [{ isForSales: true }, { isForAppSales: true }] },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    if (!stores.length) throw new BadRequestException('Choose a store.');
    return stores[0];
  }

  /** The figures for one store and day (not saved). */
  async report(dateStr?: string, storeId?: string) {
    const { date, start, end } = kampalaDay(dateStr);
    const store = await this.resolveStore(storeId);
    const inDay = { gte: start, lt: end };

    const [shopSales, appOrders, codDelivered, refunds, topups, saved, stores] = await Promise.all([
      this.prisma.shopSale.findMany({
        where: { storeId: store.id, createdAt: inDay, status: { notIn: ['CANCELLED', 'FAILED'] } },
        select: {
          id: true,
          saleNumber: true,
          paymentMethod: true,
          payments: true,
          subtotal: true,
          discount: true,
          total: true,
          createdAt: true,
          servedBy: true,
          employee: { select: { firstName: true, lastName: true } },
          items: { select: { itemId: true, quantity: true, total: true, item: { select: { name: true } } } },
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.sale.findMany({
        where: {
          storeId: store.id,
          type: { in: ['Mobile', 'Web'] },
          createdAt: inDay,
          saleStatus: { notIn: ['CANCELLED', 'FAILED', 'AWAITING_PAYMENT'] },
        },
        select: { id: true, paymentMethod: true, total: true, deliveryFee: true, saleStatus: true, refundedAmount: true },
      }),
      this.prisma.sale.findMany({
        where: {
          storeId: store.id,
          type: { in: ['Mobile', 'Web'] },
          saleStatus: 'SUCCESSFUL',
          paymentMethod: 'Cash on delivery',
          updatedAt: inDay,
        },
        select: { id: true, total: true },
      }),
      this.prisma.refund.findMany({
        where: { status: 'COMPLETED', completedAt: inDay, sale: { storeId: store.id } },
        select: { amount: true, destination: true },
      }),
      this.prisma.appPayment.findMany({
        where: { purpose: 'WALLET_TOPUP', status: 'SUCCESSFUL', completedAt: inDay },
        select: { amount: true },
      }),
      this.prisma.dailyCloseOut.findUnique({ where: { storeId_date: { storeId: store.id, date: new Date(`${date}T00:00:00Z`) } } }),
      this.prisma.store.findMany({
        where: { OR: [{ isForSales: true }, { isForAppSales: true }] },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ]);

    // POS
    const byMethod = new Map<string, Bucket>();
    const byCashier = new Map<string, Bucket>();
    const itemsSold = new Map<string, { itemId: string; name: string; quantity: number; total: number }>();
    let posGross = 0;
    let posDiscount = 0;
    let posTotal = 0;
    let cashSales = 0;
    for (const s of shopSales as any[]) {
      const gross = num(s.subtotal);
      const disc = num(s.discount);
      const total = num(s.total);
      posGross += gross;
      posDiscount += disc;
      posTotal += total;
      // Split payments: each tender counts under its own method; cash after change
      cashSales += cashOf(s);
      const tenders = tendersOf(s);
      tenders.forEach((t, i) => {
        const lbl = TENDER_LABEL[t.method] || label(t.method);
        // gross/discount attributed to the first tender so they're not double-counted
        const amt = Number(t.amount);
        bump(byMethod, lbl, lbl, i === 0 ? amt + disc : amt, i === 0 ? disc : 0, amt);
      });
      const name = s.employee ? `${s.employee.firstName} ${s.employee.lastName}`.trim() : 'Unknown';
      bump(byCashier, s.servedBy, name, gross, disc, total);
      for (const it of s.items || []) {
        const cur = itemsSold.get(it.itemId) || { itemId: it.itemId, name: it.item?.name || 'Item', quantity: 0, total: 0 };
        cur.quantity += num(it.quantity);
        cur.total += num(it.total);
        itemsSold.set(it.itemId, cur);
      }
    }

    // App & web orders
    const appByMethod = new Map<string, Bucket>();
    let appTotal = 0;
    let deliveryFees = 0;
    for (const o of appOrders as any[]) {
      appTotal += num(o.total);
      deliveryFees += num(o.deliveryFee);
      bump(appByMethod, o.paymentMethod || 'Other', o.paymentMethod || 'Other', num(o.total), 0, num(o.total));
    }

    const refundTotals = { WALLET: 0, MOBILE_MONEY: 0 } as Record<string, number>;
    for (const r of refunds as any[]) refundTotals[r.destination] = (refundTotals[r.destination] || 0) + num(r.amount);

    const report = {
      date,
      store,
      stores,
      pos: {
        count: shopSales.length,
        gross: round(posGross),
        discount: round(posDiscount),
        total: round(posTotal),
        averageSale: shopSales.length ? round(posTotal / shopSales.length) : 0,
        byPaymentMethod: sorted(byMethod),
        byCashier: sorted(byCashier),
        firstSaleAt: shopSales[0]?.createdAt || null,
        lastSaleAt: shopSales[shopSales.length - 1]?.createdAt || null,
      },
      app: {
        count: appOrders.length,
        total: round(appTotal),
        deliveryFees: round(deliveryFees),
        byPaymentMethod: sorted(appByMethod),
        cashOnDeliveryCollected: round(codDelivered.reduce((a: number, o: any) => a + num(o.total), 0)),
        cashOnDeliveryCount: codDelivered.length,
      },
      refunds: {
        count: refunds.length,
        toWallet: round(refundTotals.WALLET || 0),
        toMobileMoney: round(refundTotals.MOBILE_MONEY || 0),
        total: round((refundTotals.WALLET || 0) + (refundTotals.MOBILE_MONEY || 0)),
      },
      walletTopups: { count: topups.length, total: round(topups.reduce((a: number, t: any) => a + num(t.amount), 0)) },
      topItems: [...itemsSold.values()]
        .map((i) => ({ ...i, quantity: round(i.quantity), total: round(i.total) }))
        .sort((a, b) => b.total - a.total)
        .slice(0, 15),
      grandTotal: round(posTotal + appTotal),
      /** Cash that should be in the till from POS sales */
      expectedCash: round(cashSales),
      closeOut: saved
        ? {
            id: saved.id,
            closedByName: saved.closedByName,
            countedCash: num(saved.countedCash),
            expectedCash: num(saved.expectedCash),
            variance: num(saved.variance),
            notes: saved.notes,
            closedAt: saved.updatedAt,
          }
        : null,
    };
    return report;
  }

  async getReport(date?: string, storeId?: string) {
    return { status: 200, message: 'Close-out report', data: await this.report(date, storeId) };
  }

  /** Saves the day: counted cash vs expected, with a snapshot of the figures. */
  async close(
    staff: { id: string; name: string },
    dto: { date?: string; storeId?: string; countedCash: number; notes?: string; overwrite?: boolean },
  ) {
    const counted = Number(dto?.countedCash);
    if (!Number.isFinite(counted) || counted < 0) throw new BadRequestException('Enter the cash you counted (0 or more).');
    const report = await this.report(dto.date, dto.storeId);
    if (report.closeOut && !dto.overwrite) {
      throw new ConflictException(`${report.store.name} was already closed for ${report.date} by ${report.closeOut.closedByName}.`);
    }
    const variance = round(counted - report.expectedCash);
    const { stores: _stores, closeOut: _prev, ...snapshot } = report;
    const day = new Date(`${report.date}T00:00:00Z`);
    const data = {
      closedBy: staff.id,
      closedByName: staff.name,
      expectedCash: report.expectedCash,
      countedCash: counted,
      variance,
      totals: JSON.parse(JSON.stringify(snapshot)),
      notes: dto.notes?.trim() || null,
    };
    const saved = await this.prisma.dailyCloseOut.upsert({
      where: { storeId_date: { storeId: report.store.id, date: day } },
      create: { storeId: report.store.id, date: day, ...data },
      update: data,
    });
    return {
      status: 200,
      message: variance === 0 ? 'Day closed — cash balances.' : `Day closed — cash is ${variance > 0 ? 'over' : 'short'} by UGX ${Math.abs(variance).toLocaleString()}.`,
      data: { id: saved.id, date: report.date, store: report.store, expectedCash: report.expectedCash, countedCash: counted, variance, wasReopened: !!report.closeOut },
    };
  }

  /** Recent close-outs (history table). */
  async history(storeId?: string, take = 30) {
    const rows = await this.prisma.dailyCloseOut.findMany({
      where: storeId ? { storeId } : {},
      orderBy: { date: 'desc' },
      take: Math.min(Math.max(Number(take) || 30, 1), 180),
      select: {
        id: true,
        date: true,
        closedByName: true,
        expectedCash: true,
        countedCash: true,
        variance: true,
        notes: true,
        updatedAt: true,
        store: { select: { id: true, name: true } },
        totals: true,
      },
    });
    return {
      status: 200,
      message: 'ok',
      data: rows.map((r: any) => ({
        ...r,
        date: new Date(r.date).toISOString().slice(0, 10),
        expectedCash: num(r.expectedCash),
        countedCash: num(r.countedCash),
        variance: num(r.variance),
        grandTotal: num(r.totals?.grandTotal),
        salesCount: num(r.totals?.pos?.count) + num(r.totals?.app?.count),
        totals: undefined,
      })),
    };
  }
}
