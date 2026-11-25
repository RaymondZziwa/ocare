import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import { AdminGuard } from 'src/access/admin.guard';
import { BILL_UTILITIES, PayoutsService, UTILITY_LABEL } from './payouts.service';
import { FinanceTransactionsService } from './transactions.service';
import { SweepService } from './sweep.service';
import { ReconciliationService } from './reconciliation.service';

export class WithdrawDto {
  @IsString() @IsNotEmpty() walletId: string;
  @IsString() @IsNotEmpty() channelId: string;
  @Type(() => Number) @IsNumber() @Min(500) @Max(10_000_000) amount: number;
  @IsOptional() @IsString() @MaxLength(255) description?: string;
}

export class BillVerifyDto {
  @IsIn(BILL_UTILITIES as unknown as string[]) utilityCode: string;
  @IsString() @IsNotEmpty() @MaxLength(40) meterNumber: string;
  @IsOptional() @IsString() area?: string;
  @IsOptional() @IsString() bouquetCode?: string;
}

export class BillPayDto extends BillVerifyDto {
  @IsString() @IsNotEmpty() walletId: string;
  @Type(() => Number) @IsNumber() @Min(1000) @Max(10_000_000) amount: number;
  @IsString() @IsNotEmpty() phone: string;
  @IsOptional() @IsString() @MaxLength(120) customerName?: string;
  @IsOptional() @IsBoolean() save?: boolean;
  @IsOptional() @IsString() @MaxLength(80) label?: string;
}

/** Finance → Transactions, withdrawals and bill payments (all through Marz). */
@Controller('api/finance')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermission('access_finance_module')
export class FinanceController {
  constructor(
    private readonly payouts: PayoutsService,
    private readonly txns: FinanceTransactionsService,
    private readonly audit: AuditService,
    private readonly sweeps: SweepService,
    private readonly recon: ReconciliationService,
  ) {}

  // ───── automatic withdrawals ─────

  // Lives in Branding & Settings (System Configuration) → Administrator only
  @Get('sweep-settings')
  @UseGuards(AdminGuard)
  sweepSettings() {
    return this.sweeps.settings();
  }

  @Put('sweep-settings')
  @UseGuards(AdminGuard)
  async saveSweep(@Req() req: any, @Body() body: any) {
    const res = await this.sweeps.save({
      enabled: body?.enabled,
      walletId: body?.walletId,
      channelId: body?.channelId,
      times: body?.times,
      minAmount: body?.minAmount,
      keepAmount: body?.keepAmount,
    });
    await this.audit.log(req, {
      action: 'SWEEP_SETTINGS_CHANGED',
      entity: 'Company',
      entityId: 'sweep',
      summary: res.data.enabled ? `Automatic withdrawals on at ${res.data.times.join(', ')}` : 'Automatic withdrawals turned off',
    });
    return res;
  }

  @Post('sweep/run')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AdminGuard)
  async runSweep(@Req() req: any) {
    const res = await this.sweeps.runNow();
    await this.audit.log(req, { action: 'SWEEP_RUN', entity: 'Company', entityId: 'sweep', summary: res.message });
    return res;
  }

  // ───── Marz reconciliation ─────

  @Get('reconciliation')
  reconHistory() {
    return this.recon.history();
  }

  @Post('reconciliation/run')
  @HttpCode(HttpStatus.OK)
  runRecon(@Req() req: any, @Body() body: any) {
    return this.recon.run({ from: body?.from, to: body?.to }, req.user?.id);
  }

  /** ?kind=POS_MOMO,BILL &direction=IN|OUT &status=PENDING|SUCCESSFUL|FAILED|NEEDS_ATTENTION &from &to (YYYY-MM-DD) &search &page */
  @Get('transactions')
  list(@Query() q: any) {
    return this.txns.list(q);
  }

  @Post('transactions/refresh')
  @HttpCode(HttpStatus.OK)
  refresh() {
    return this.payouts.refreshPending();
  }

  @Get('marz-statement')
  statement(@Query() q: any) {
    return this.txns.marzStatement(q);
  }

  /** Fees and the most that can be withdrawn from a wallet to a channel */
  @Get('withdraw/quote')
  quote(@Query('walletId') walletId: string, @Query('channelId') channelId: string) {
    return this.payouts.quote(walletId, channelId);
  }

  @Post('withdraw')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('withdraw_funds')
  async withdraw(@Req() req: any, @Body() dto: WithdrawDto) {
    const res = await this.payouts.withdraw({ walletId: dto.walletId, channelId: dto.channelId, amount: dto.amount, description: dto.description }, req.user?.id);
    await this.audit.log(req, {
      action: 'FUNDS_WITHDRAWN',
      entity: 'WithdrawHistory',
      entityId: res.data?.id,
      summary: `Withdrew UGX ${Number(dto.amount).toLocaleString()} from ${res.data?.wallet?.name || 'wallet'} to ${res.data?.channel?.name || 'channel'}`,
    });
    return res;
  }

  @Get('bills/options')
  billOptions() {
    return this.payouts.billOptions();
  }

  @Get('bills')
  bills(@Query() q: any) {
    return this.payouts.listBills(q);
  }

  @Post('bills/verify')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('withdraw_funds')
  verifyBill(@Body() dto: BillVerifyDto) {
    return this.payouts.verifyBill(dto);
  }

  @Post('bills/pay')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('withdraw_funds')
  async payBill(@Req() req: any, @Body() dto: BillPayDto) {
    const res = await this.payouts.payBill(dto, req.user?.id);
    await this.audit.log(req, {
      action: 'BILL_PAID',
      entity: 'BillPayment',
      entityId: res.data?.id,
      summary: `Paid ${UTILITY_LABEL[dto.utilityCode] || dto.utilityCode} ${dto.meterNumber}: UGX ${Number(dto.amount).toLocaleString()}`,
    });
    return res;
  }

  @Delete('bills/saved/:id')
  @RequirePermission('withdraw_funds')
  removeSaved(@Param('id') id: string) {
    return this.payouts.removeSavedBill(id);
  }
}
