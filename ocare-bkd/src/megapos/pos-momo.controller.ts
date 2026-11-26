import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import { PosMomoService } from './pos-momo.service';

@Controller('api/pos-momo')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class PosMomoController {
  constructor(
    private readonly momo: PosMomoService,
    private readonly audit: AuditService,
  ) {}

  /** Body: the same sale the till would save, plus `phone`. Payments must include a momo tender. */
  @Post('initiate')
  @HttpCode(HttpStatus.OK)
  async initiate(@Req() req: any, @Body() dto: any) {
    const res = await this.momo.initiate(dto);
    await this.audit.log(req, {
      action: 'POS_MOMO_REQUESTED',
      entity: 'PosMomoPayment',
      entityId: res.data.id,
      summary: `Mobile money request UGX ${res.data.charged.toLocaleString()} to ${res.data.phone}`,
    });
    return res;
  }

  /** ?amount= → what the customer will approve on their phone */
  @Get('quote')
  quote(@Query('amount') amount: string) {
    return this.momo.quote(Number(amount));
  }

  @Get(':id/status')
  status(@Param('id') id: string) {
    return this.momo.status(id);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id') id: string) {
    return this.momo.cancel(id);
  }

  @Get('wallet')
  @RequirePermission('close_out_day')
  wallet(@Query() q: any) {
    return this.momo.wallet(q);
  }

  @Get()
  recent(@Query('storeId') storeId?: string) {
    return this.momo.recent(storeId);
  }
}
