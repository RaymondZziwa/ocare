import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { OwnerReportService } from './owner-report.service';

@Controller('api/owner-report')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class OwnerReportController {
  constructor(private readonly report: OwnerReportService) {}

  /** The email as HTML, for the preview on the settings page. */
  @Get('preview')
  @RequirePermission('manage_settings')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async preview(@Query('date') date?: string) {
    return this.report.html(await this.report.build(date));
  }

  /** Send now (to the saved recipients, or to one address for a test). */
  @Post('send')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('manage_settings')
  send(@Body() dto: { date?: string; to?: string }) {
    return this.report.send(dto?.date, dto?.to ? [dto.to] : undefined);
  }
}
