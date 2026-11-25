import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import { ChannelService } from './channel.service';
import { CreateChannelDto, UpdateChannelDto } from './dto';

@Controller('api/channels')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermission('access_finance_module')
export class ChannelController {
  constructor(
    private readonly channelService: ChannelService,
    private readonly audit: AuditService,
  ) {}

  @Get('all')
  findAll() {
    return this.channelService.findAll();
  }

  @Get('supported-banks')
  getSupportedBanks() {
    return this.channelService.getSupportedBanks();
  }

  /** Registered name for a mobile money number (?phone=0772...) */
  @Get('phone-name')
  phoneName(@Query('phone') phone: string) {
    return this.channelService.lookupPhoneName(phone);
  }

  @Post('create')
  @RequirePermission('withdraw_funds')
  async create(@Req() req: any, @Body() dto: CreateChannelDto) {
    const res = await this.channelService.create(dto);
    await this.audit.log(req, { action: 'CHANNEL_ADDED', entity: 'WithdrawChannel', entityId: res.data.id, summary: `Withdraw channel added: ${res.data.name}` });
    return res;
  }

  @Patch('modify/:id')
  @RequirePermission('withdraw_funds')
  async update(@Req() req: any, @Param('id') id: string, @Body() dto: UpdateChannelDto) {
    const res = await this.channelService.update(id, dto);
    await this.audit.log(req, { action: 'CHANNEL_CHANGED', entity: 'WithdrawChannel', entityId: id, summary: `Withdraw channel changed: ${res.data.name}` });
    return res;
  }

  @Delete('delete/:id')
  @RequirePermission('withdraw_funds')
  async remove(@Req() req: any, @Param('id') id: string) {
    const res = await this.channelService.remove(id);
    await this.audit.log(req, { action: 'CHANNEL_DELETED', entity: 'WithdrawChannel', entityId: id, summary: `Withdraw channel deleted: ${res.data.name}` });
    return res;
  }

  @Get('bank-account/validation/:id')
  @RequirePermission('withdraw_funds')
  validateBankAccount(@Param('id') id: string) {
    return this.channelService.validateBankAccountDetails(id);
  }

  @Get(':id/mobile-money/send-code')
  @RequirePermission('withdraw_funds')
  sendMobileMoneyVerificationCode(@Param('id') id: string) {
    return this.channelService.sendMobileMoneyVerificationCode(id);
  }

  @Post(':id/mobile-money/verify')
  @RequirePermission('withdraw_funds')
  async verifyMobileMoneyCode(@Req() req: any, @Param('id') id: string, @Body('code') code: string) {
    const res = await this.channelService.validateMobileMoneyVerificationCode(id, code);
    await this.audit.log(req, { action: 'CHANNEL_VERIFIED', entity: 'WithdrawChannel', entityId: id, summary: `Mobile money channel verified: ${res.data.phoneNumber}` });
    return res;
  }
}
