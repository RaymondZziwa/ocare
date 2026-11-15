import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { loadStaffContext } from 'src/access/permissions.guard';
import { AuditService } from 'src/access/audit.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { ShiftsService } from './shifts.service';

@Controller('api/shifts')
@UseGuards(JwtAuthGuard)
export class ShiftsController {
  constructor(
    private readonly shifts: ShiftsService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('current')
  current(@Req() req: any, @Query('storeId') storeId: string) {
    return this.shifts.current(req.user.id, storeId);
  }

  @Get('cashiers')
  cashiers() {
    return this.shifts.cashiers();
  }

  @Get()
  list(@Query('date') date?: string, @Query('storeId') storeId?: string) {
    return this.shifts.list({ date, storeId });
  }

  @Post('open')
  @HttpCode(HttpStatus.OK)
  async open(@Req() req: any, @Body() dto: { storeId: string; openingFloat: number; notes?: string }) {
    const r = await this.shifts.open(req.user.id, dto);
    await this.audit.log(req, { action: 'SHIFT_OPENED', entity: 'CashShift', entityId: r.data.id, summary: `Opened shift with float UGX ${Number(dto.openingFloat).toLocaleString()}` });
    return r;
  }

  @Post(':id/drop')
  @HttpCode(HttpStatus.OK)
  async drop(@Req() req: any, @Param('id') id: string, @Body() dto: { amount: number; note?: string }) {
    const staff = await loadStaffContext(this.prisma, req);
    const r = await this.shifts.drop(id, staff, dto);
    await this.audit.log(req, { action: 'CASH_DROP', entity: 'CashShift', entityId: id, summary: `Cash drop UGX ${Number(dto.amount).toLocaleString()}${dto.note ? ` — ${dto.note}` : ''}` });
    return r;
  }

  @Post(':id/close')
  @HttpCode(HttpStatus.OK)
  async close(@Req() req: any, @Param('id') id: string, @Body() dto: { countedCash: number; notes?: string; handOverToId?: string; nextFloat?: number }) {
    const staff = await loadStaffContext(this.prisma, req);
    const r = await this.shifts.close(id, staff, dto);
    const d: any = r.data;
    await this.audit.log(req, {
      action: dto.handOverToId ? 'SHIFT_HANDED_OVER' : 'SHIFT_CLOSED',
      entity: 'CashShift',
      entityId: id,
      summary: `Closed shift: counted UGX ${d.countedCash?.toLocaleString()} vs expected UGX ${d.expectedCash?.toLocaleString()} (variance ${d.variance >= 0 ? '+' : ''}${d.variance?.toLocaleString()})`,
      details: d,
    });
    return r;
  }
}
