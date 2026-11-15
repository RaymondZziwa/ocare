/* eslint-disable @typescript-eslint/no-explicit-any */

export type TenderMethod = 'cash' | 'momo' | 'card';

export interface Tender {
  method: TenderMethod;
  /** Amount applied to the sale (for cash: after change) */
  amount: number;
  /** Cash handed over by the customer */
  tendered?: number;
  change?: number;
  phone?: string;
  reference?: string;
}

const n = (v: unknown) => (v == null ? 0 : Number(v));

/** A sale's tenders — old sales without a tender list count as one tender of their payment method. */
export function tendersOf(sale: { payments?: any; paymentMethod?: string | null; total?: any }): Tender[] {
  if (Array.isArray(sale.payments) && sale.payments.length) {
    return sale.payments.map((t: any) => ({ ...t, amount: n(t.amount) }));
  }
  const m = (sale.paymentMethod || 'cash').toLowerCase();
  const method: TenderMethod = m === 'cash' ? 'cash' : m === 'momo' || m.includes('mobile') ? 'momo' : 'card';
  return [{ method, amount: n(sale.total) }];
}

export const cashOf = (sale: any) => tendersOf(sale).filter((t) => t.method === 'cash').reduce((a, t) => a + n(t.amount), 0);

export const TENDER_LABEL: Record<TenderMethod, string> = { cash: 'Cash', momo: 'Mobile money', card: 'Card / other' };

/** Payment method label stored on the sale: the single tender, or "split". */
export const methodLabel = (tenders: Tender[]) => (tenders.length === 1 ? tenders[0].method : 'split');
