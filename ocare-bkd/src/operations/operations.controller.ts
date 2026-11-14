import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard, loadStaffContext } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { StockAlertsService } from './stock-alerts.service';
import { CloseOutService } from './close-out.service';

@Controller('api/operations')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class OperationsController {
  constructor(
    private readonly alerts: StockAlertsService,
    private readonly closeOut: CloseOutService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  // ───── Stock alerts (expiry, low stock, reorder) ─────
  @Get('stock-alerts')
  stockAlerts(
    @Query('storeId') storeId?: string,
    @Query('expiryDays') expiryDays?: string,
    @Query('leadDays') leadDays?: string,
    @Query('coverDays') coverDays?: string,
    @Query('historyDays') historyDays?: string,
  ) {
    return this.alerts.all({
      storeId,
      expiryDays: Number(expiryDays),
      leadDays: Number(leadDays),
      coverDays: Number(coverDays),
      historyDays: Number(historyDays),
    });
  }

  @Get('stock-alerts/summary')
  stockAlertSummary(@Query('storeId') storeId?: string) {
    return this.alerts.summary({ storeId });
  }

  // ───── Daily close-out ─────
  @Get('close-out')
  closeOutReport(@Query('date') date?: string, @Query('storeId') storeId?: string) {
    return this.closeOut.getReport(date, storeId);
  }

  @Get('close-out/history')
  closeOutHistory(@Query('storeId') storeId?: string, @Query('take') take?: string) {
    return this.closeOut.history(storeId, Number(take));
  }

  @Post('close-out')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('close_out_day')
  async close(
    @Req() req: any,
    @Body() dto: { date?: string; storeId?: string; countedCash: number; notes?: string; overwrite?: boolean },
  ) {
    const staff = await loadStaffContext(this.prisma, req);
    const result = await this.closeOut.close({ id: staff?.id || req.user?.id, name: staff?.name || 'Staff' }, dto);
    const d = result.data;
    await this.audit.log(req, {
      action: d.wasReopened ? 'DAY_RECLOSED' : 'DAY_CLOSED',
      entity: 'Store',
      entityId: d.store.id,
      summary: `${d.wasReopened ? 'Re-closed' : 'Closed'} ${d.store.name} for ${d.date}: counted UGX ${d.countedCash.toLocaleString()} vs expected UGX ${d.expectedCash.toLocaleString()} (variance ${d.variance >= 0 ? '+' : ''}${d.variance.toLocaleString()})`,
      details: { ...d, notes: dto?.notes },
    });
    return result;
  }
}
