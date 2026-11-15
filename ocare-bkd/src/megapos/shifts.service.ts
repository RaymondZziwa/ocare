import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { kampalaDay } from 'src/operations/kampala-time';
import { cashOf, tendersOf, TENDER_LABEL } from './tenders';

/* eslint-disable @typescript-eslint/no-explicit-any */

const num = (v: unknown) => (v == null ? 0 : Number(v));
const round = (v: number) => Math.round(v * 100) / 100;

/**
 * Cash shifts: a cashier opens the till with a float, may drop cash to the safe during the
 * day, then counts the drawer at the end (or hands over to the next cashier).
 * Expected cash = float + cash taken − change given (already netted) − drops.
 */
@Injectable()
export class ShiftsService {
  constructor(private readonly prisma: PrismaService) {}

  async openShiftFor(cashierId: string, storeId: string) {
    return this.prisma.cashShift.findFirst({ where: { cashierId, storeId, status: 'OPEN' }, orderBy: { openedAt: 'desc' } });
  }

  private async figures(shift: any) {
    const sales = await this.prisma.shopSale.findMany({
      where: { shiftId: shift.id, status: { notIn: ['CANCELLED', 'FAILED'] } },
      select: { total: true, payments: true, paymentMethod: true, discount: true },
    });
    const byMethod: Record<string, { label: string; count: number; total: number }> = {};
    let salesTotal = 0;
    let discount = 0;
    for (const s of sales as any[]) {
      salesTotal += num(s.total);
      discount += num(s.discount);
      for (const t of tendersOf(s)) {
        const b = (byMethod[t.method] ||= { label: TENDER_LABEL[t.method] || t.method, count: 0, total: 0 });
        b.count += 1;
        b.total += num(t.amount);
      }
    }
    const cashIn = (sales as any[]).reduce((a, s) => a + cashOf(s), 0);
    const expected = num(shift.openingFloat) + cashIn - num(shift.cashDrops);
    return {
      salesCount: sales.length,
      salesTotal: round(salesTotal),
      discount: round(discount),
      cashIn: round(cashIn),
      byMethod: Object.values(byMethod).map((b) => ({ ...b, total: round(b.total) })),
      expectedCash: round(expected),
    };
  }

  private async present(shift: any) {
    const live = shift.status === 'OPEN' ? await this.figures(shift) : (shift.totals as any) || (await this.figures(shift));
    return {
      id: shift.id,
      status: shift.status,
      storeId: shift.storeId,
      storeName: shift.store?.name,
      cashierId: shift.cashierId,
      cashierName: shift.cashier ? `${shift.cashier.firstName} ${shift.cashier.lastName}`.trim() : undefined,
      openingFloat: num(shift.openingFloat),
      cashDrops: num(shift.cashDrops),
      openedAt: shift.openedAt,
      closedAt: shift.closedAt,
      countedCash: shift.countedCash == null ? null : num(shift.countedCash),
      variance: shift.variance == null ? null : num(shift.variance),
      notes: shift.notes,
      handedOverToId: shift.handedOverToId,
      ...live,
      expectedCash: shift.expectedCash == null ? live.expectedCash : num(shift.expectedCash),
    };
  }

  private include = { store: { select: { name: true } }, cashier: { select: { firstName: true, lastName: true } } } as const;

  async current(cashierId: string, storeId: string) {
    const shift = storeId ? await this.prisma.cashShift.findFirst({ where: { cashierId, storeId, status: 'OPEN' }, include: this.include, orderBy: { openedAt: 'desc' } }) : null;
    const company: any = await this.prisma.company.findFirst({ select: { requireShift: true } as any });
    return { status: 200, message: 'ok', data: { shift: shift ? await this.present(shift) : null, requireShift: !!company?.requireShift } };
  }

  async open(cashierId: string, dto: { storeId: string; openingFloat: number; notes?: string }) {
    if (!dto?.storeId) throw new BadRequestException('Choose the store.');
    const float = Number(dto.openingFloat);
    if (!Number.isFinite(float) || float < 0) throw new BadRequestException('Enter the opening float (0 or more).');
    const existing = await this.openShiftFor(cashierId, dto.storeId);
    if (existing) throw new BadRequestException('You already have an open shift on this till.');
    const shift = await this.prisma.cashShift.create({
      data: { storeId: dto.storeId, cashierId, openingFloat: float, notes: dto.notes?.trim() || null },
      include: this.include,
    });
    return { status: 200, message: 'Shift opened', data: await this.present(shift) };
  }

  private async own(id: string, staff: { id: string; isSuper?: boolean; permissions?: string[] }) {
    const shift = await this.prisma.cashShift.findUnique({ where: { id }, include: this.include });
    if (!shift) throw new NotFoundException('Shift not found.');
    const canManage = staff.isSuper || staff.permissions?.includes('close_out_day');
    if (shift.cashierId !== staff.id && !canManage) throw new ForbiddenException('Only the cashier or a manager can change this shift.');
    return shift;
  }

  async drop(id: string, staff: any, dto: { amount: number; note?: string }) {
    const shift = await this.own(id, staff);
    if (shift.status !== 'OPEN') throw new BadRequestException('This shift is closed.');
    const amount = Number(dto?.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Enter the amount taken out.');
    const updated = await this.prisma.cashShift.update({
      where: { id },
      data: {
        cashDrops: { increment: amount },
        notes: [shift.notes, `Cash drop UGX ${amount.toLocaleString()}${dto.note ? ` — ${dto.note}` : ''} (${new Date().toLocaleTimeString('en-UG', { timeZone: 'Africa/Kampala' })})`].filter(Boolean).join('\n'),
      },
      include: this.include,
    });
    return { status: 200, message: 'Cash drop recorded', data: await this.present(updated) };
  }

  async close(id: string, staff: any, dto: { countedCash: number; notes?: string; handOverToId?: string; nextFloat?: number }) {
    const shift = await this.own(id, staff);
    if (shift.status !== 'OPEN') throw new BadRequestException('This shift is already closed.');
    const counted = Number(dto?.countedCash);
    if (!Number.isFinite(counted) || counted < 0) throw new BadRequestException('Enter the cash you counted.');
    const f = await this.figures(shift);
    const variance = round(counted - f.expectedCash);
    if (variance !== 0 && !dto.notes?.trim()) throw new BadRequestException('Explain the difference before closing the shift.');

    let next: any = null;
    if (dto.handOverToId) {
      const emp = await this.prisma.employee.findUnique({ where: { id: dto.handOverToId }, select: { id: true, isActive: true } });
      if (!emp || !emp.isActive) throw new BadRequestException('Choose an active staff member to hand over to.');
      if (emp.id === shift.cashierId) throw new BadRequestException('Hand over to a different cashier.');
      const already = await this.openShiftFor(emp.id, shift.storeId);
      if (already) throw new BadRequestException('That cashier already has an open shift on this till.');
      const nextFloat = dto.nextFloat == null ? counted : Number(dto.nextFloat);
      if (!Number.isFinite(nextFloat) || nextFloat < 0 || nextFloat > counted) throw new BadRequestException('The float handed over must be between 0 and the counted cash.');
      next = await this.prisma.cashShift.create({
        data: { storeId: shift.storeId, cashierId: emp.id, openingFloat: nextFloat, notes: `Handed over from previous shift` },
      });
    }

    const closed = await this.prisma.cashShift.update({
      where: { id },
      data: {
        status: 'CLOSED',
        closedAt: new Date(),
        expectedCash: f.expectedCash,
        countedCash: counted,
        variance,
        totals: f as any,
        notes: [shift.notes, dto.notes?.trim()].filter(Boolean).join('\n') || null,
        handedOverToId: next?.id || null,
      },
      include: this.include,
    });
    return {
      status: 200,
      message: variance === 0 ? 'Shift closed — cash balances.' : `Shift closed — cash is ${variance > 0 ? 'over' : 'short'} by UGX ${Math.abs(variance).toLocaleString()}.`,
      data: { ...(await this.present(closed)), nextShiftId: next?.id || null },
    };
  }

  async list(q: { date?: string; storeId?: string }) {
    const { start, end } = kampalaDay(q.date);
    const shifts = await this.prisma.cashShift.findMany({
      where: {
        ...(q.storeId ? { storeId: q.storeId } : {}),
        OR: [{ openedAt: { gte: start, lt: end } }, { closedAt: { gte: start, lt: end } }, { status: 'OPEN', openedAt: { lt: end } }],
      },
      include: this.include,
      orderBy: { openedAt: 'asc' },
    });
    return { status: 200, message: 'ok', data: await Promise.all(shifts.map((s: any) => this.present(s))) };
  }

  /** Active staff to hand the till over to. */
  async cashiers() {
    const rows = await this.prisma.employee.findMany({
      where: { isActive: true },
      select: { id: true, firstName: true, lastName: true },
      orderBy: { firstName: 'asc' },
      take: 500,
    });
    return { status: 200, message: 'ok', data: rows.map((e: any) => ({ id: e.id, name: `${e.firstName} ${e.lastName}`.trim() })) };
  }
}
