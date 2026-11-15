import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import { PurchaseOrdersService } from './purchase-orders.service';

@Controller('api/purchase-orders')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermission('manage_purchase_orders')
export class PurchaseOrdersController {
  constructor(
    private readonly orders: PurchaseOrdersService,
    private readonly audit: AuditService,
  ) {}

  /** Reorder suggestions grouped by supplier, ready to turn into orders. */
  @Get('suggestions')
  suggestions(@Query('storeId') storeId?: string) {
    return this.orders.suggestions(storeId);
  }

  @Get()
  list(@Query() q: any) {
    return this.orders.list(q);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.orders.get(id);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  async create(@Req() req: any, @Body() dto: any) {
    const r = await this.orders.create(req.user.id, dto);
    await this.audit.log(req, { action: 'PO_CREATED', entity: 'PurchaseOrder', entityId: r.data.id, summary: `${r.data.number} for ${r.data.supplierName} (${r.data.items.length} lines)` });
    return r;
  }

  @Put(':id')
  update(@Param('id') id: string, @Body() dto: any) {
    return this.orders.update(id, dto);
  }

  @Post(':id/send')
  @HttpCode(HttpStatus.OK)
  async send(@Req() req: any, @Param('id') id: string, @Body() dto: { via: 'whatsapp' | 'email' | 'printed'; email?: string }) {
    const r = await this.orders.send(id, dto?.via || 'printed', dto?.email);
    await this.audit.log(req, { action: 'PO_SENT', entity: 'PurchaseOrder', entityId: id, summary: `${r.data.number} sent by ${dto?.via || 'printed'}` });
    return r;
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  async cancel(@Req() req: any, @Param('id') id: string) {
    const r = await this.orders.cancel(id);
    await this.audit.log(req, { action: 'PO_CANCELLED', entity: 'PurchaseOrder', entityId: id, summary: `${r.data.number} cancelled` });
    return r;
  }

  /** Goods received: { invoiceNumber, invoiceDate?, notes?, lines: [{ itemId, orderItemId?, quantity, batchNumber, expiryDate, buyingPrice, sellingPrice, wholesalePrice?, barcode? }] } */
  @Post(':id/receive')
  @HttpCode(HttpStatus.OK)
  async receive(@Req() req: any, @Param('id') id: string, @Body() dto: any) {
    const r = await this.orders.receive(id, req.user.id, dto);
    await this.audit.log(req, { action: 'GOODS_RECEIVED', entity: 'PurchaseOrder', entityId: id, summary: `${r.data.number}: ${r.message} (invoice ${dto?.invoiceNumber})` });
    return r;
  }
}
