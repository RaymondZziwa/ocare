import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import { ProfitService } from './profit.service';
import { ExpiryService } from './expiry.service';
import { StockCountService } from './stock-count.service';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Reports → Profit & dead stock */
@Controller('api/profit')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermission('view_sales_reports', 'access_finance_module')
export class ProfitController {
  constructor(private readonly profit: ProfitService) {}

  /** ?from=YYYY-MM-DD&to=YYYY-MM-DD&storeId&deadDays=60 */
  @Get()
  report(@Query() q: any) {
    return this.profit.report(q);
  }

  @Get('dead-stock')
  dead(@Query() q: any) {
    return this.profit.deadStock(q).then((data) => ({ status: 200, message: 'ok', data }));
  }
}

/** Inventory → Expiry & Returns */
@Controller('api/expiry')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermission('access_inventory_module', 'view_inventory_reports', 'adjust_stock')
export class ExpiryController {
  constructor(
    private readonly expiry: ExpiryService,
    private readonly audit: AuditService,
  ) {}

  /** ?days=90&storeId&includeExpired=true */
  @Get()
  list(@Query() q: any) {
    return this.expiry.list(q);
  }

  @Post('batches/:id/clearance')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('adjust_stock')
  async clearance(@Req() req: any, @Param('id') id: string, @Body('price') price: number) {
    const res = await this.expiry.setClearance(id, price);
    await this.audit.log(req, { action: 'CLEARANCE_PRICE', entity: 'Batch', entityId: id, summary: res.message });
    return res;
  }

  @Delete('batches/:id/clearance')
  @RequirePermission('adjust_stock')
  async clearClearance(@Req() req: any, @Param('id') id: string) {
    const res = await this.expiry.clearClearance(id);
    await this.audit.log(req, { action: 'CLEARANCE_ENDED', entity: 'Batch', entityId: id, summary: 'Normal price restored' });
    return res;
  }

  @Get('returns')
  returns(@Query() q: any) {
    return this.expiry.listReturns(q);
  }

  @Post('returns')
  @RequirePermission('adjust_stock')
  async createReturn(@Req() req: any, @Body() body: any) {
    const res = await this.expiry.createReturn(
      { supplierId: body?.supplierId, storeId: body?.storeId, reason: body?.reason, notes: body?.notes, items: Array.isArray(body?.items) ? body.items : [] },
      req.user?.id,
    );
    await this.audit.log(req, { action: 'SUPPLIER_RETURN_CREATED', entity: 'SupplierReturn', entityId: res.data.id, summary: res.message });
    return res;
  }

  @Post('returns/:id/send')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('adjust_stock')
  async send(@Req() req: any, @Param('id') id: string) {
    const res = await this.expiry.sendReturn(id, req.user?.id);
    await this.audit.log(req, { action: 'SUPPLIER_RETURN_SENT', entity: 'SupplierReturn', entityId: id, summary: res.message });
    return res;
  }

  @Post('returns/:id/credit')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('adjust_stock')
  async credit(@Req() req: any, @Param('id') id: string, @Body('amount') amount: number) {
    const res = await this.expiry.creditReturn(id, amount);
    await this.audit.log(req, { action: 'SUPPLIER_RETURN_CREDITED', entity: 'SupplierReturn', entityId: id, summary: `Credit UGX ${Number(amount || 0).toLocaleString()}` });
    return res;
  }

  @Post('returns/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('adjust_stock')
  cancel(@Param('id') id: string) {
    return this.expiry.cancelReturn(id);
  }
}

/** Inventory → Stock Count (phone) */
@Controller('api/stock-counts')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermission('access_inventory_module', 'adjust_stock')
export class StockCountController {
  constructor(
    private readonly counts: StockCountService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  list(@Query() q: any) {
    return this.counts.list(q);
  }

  @Post()
  create(@Req() req: any, @Body() body: any) {
    return this.counts.create({ storeId: body?.storeId, name: body?.name, notes: body?.notes }, req.user?.id);
  }

  @Get(':id/lookup')
  lookup(@Param('id') id: string, @Query('code') code: string) {
    return this.counts.lookup(id, code);
  }

  @Post(':id/lines')
  @HttpCode(HttpStatus.OK)
  record(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    return this.counts.record(id, { batchId: body?.batchId, quantity: body?.quantity, mode: body?.mode === 'add' ? 'add' : 'set' }, req.user?.id);
  }

  @Delete(':id/lines/:batchId')
  removeLine(@Param('id') id: string, @Param('batchId') batchId: string) {
    return this.counts.removeLine(id, batchId);
  }

  /** Counted vs system — managers only (counting is blind) */
  @Get(':id/review')
  @RequirePermission('adjust_stock')
  review(@Param('id') id: string, @Query('full') full?: string) {
    return this.counts.review(id, full === 'true');
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('adjust_stock')
  async complete(@Req() req: any, @Param('id') id: string, @Body('full') full?: boolean) {
    const res = await this.counts.complete(id, req.user?.id, !!full);
    await this.audit.log(req, { action: 'STOCK_COUNT_APPLIED', entity: 'StockCount', entityId: id, summary: res.message });
    return res;
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('adjust_stock')
  cancel(@Param('id') id: string) {
    return this.counts.cancel(id);
  }
}
