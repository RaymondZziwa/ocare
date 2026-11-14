import {
  Controller,
  Post,
  Body,
  Get,
  Param,
  Delete,
  HttpCode,
  HttpStatus,
  Query,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { SalesService } from './sales.service';
import { CreateSaleDto } from 'src/dto/pos.dto';
import { CreateDraftSaleDto } from 'src/dto/draftSale.dto';
import { SystemPosService } from './systemPos.service';
import { CreateSystemSaleDto } from 'src/dto/systemSale.dto';

@Controller('api/sales')
export class SalesController {
  constructor(
    private readonly salesService: SalesService,
    private readonly systemPosService: SystemPosService,
    private readonly audit: AuditService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('create')
  @HttpCode(HttpStatus.OK) // matches the service's returned status 200
  async create(@Body() createSaleDto: CreateSaleDto) {
    return this.salesService.create(createSaleDto);
  }

  @Post('system-sale')
  @HttpCode(HttpStatus.OK) // matches the service's returned status 200
  async createSystemSale(@Body() createSaleDto:  CreateSystemSaleDto) {
    return this.systemPosService.saveSale(createSaleDto);
  }

  @Patch('system-sale/:id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('edit_sales')
  async updateSystemSale(@Req() req: any, @Param('id') id: string, @Body() updateSaleDto: CreateSystemSaleDto) {
    const before = await this.saleSnapshot(id);
    const result = await this.systemPosService.updateSale(id, updateSaleDto);
    const after = await this.saleSnapshot(id);
    await this.audit.log(req, {
      action: 'SALE_EDITED',
      entity: 'ShopSale',
      entityId: id,
      summary: `Edited sale ${before?.saleNumber || id}: total ${fmt(before?.total)} → ${fmt(after?.total)}`,
      details: { before, after },
    });
    return result;
  }

  @Delete('system-sale/:id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('delete_sales')
  async deleteSystemSale(@Req() req: any, @Param('id') id: string) {
    const before = await this.saleSnapshot(id);
    const result = await this.systemPosService.deleteSale(id);
    await this.audit.log(req, {
      action: 'SALE_DELETED',
      entity: 'ShopSale',
      entityId: id,
      summary: `Deleted sale ${before?.saleNumber || id} (${fmt(before?.total)}, ${before?.paymentMethod || '—'})`,
      details: { before },
    });
    return result;
  }

  /** What the sale looked like, for the audit log. */
  private async saleSnapshot(id: string) {
    try {
      return await this.prisma.shopSale.findUnique({
        where: { id },
        select: {
          saleNumber: true,
          total: true,
          discount: true,
          paymentMethod: true,
          createdAt: true,
          servedBy: true,
          items: { select: { itemId: true, quantity: true, unitPrice: true, total: true, item: { select: { name: true } } } },
        },
      });
    } catch {
      return null;
    }
  }

  @Get('system-sales')
  async findAllSystemSales() {
    return this.systemPosService.findAll();
  }

  @Get('system-sale/:id')
  async findOneSystemSale(@Param('id') id: string) {
    return this.systemPosService.findOne(id);
  }

  @Post('save-draft')
  async saveDraft(@Body() dto: CreateDraftSaleDto) {
    return this.salesService.saveDraft(dto);
  }

  @Get()
  async findAll() {
    return this.salesService.findAll();
  }

  @Get('all-draft-sales')
  async findAllDraftSales() {
    return this.salesService.getAllDraftSales();
  }

  @Post('generate-quotation')
  async getQuotation(@Body() dto: { email: string; draftId: string }) {
    return this.salesService.getQuotation(dto.email, dto.draftId);
  }

  @Post('delete-draft')
  async deleteDraft(@Body() dto: { draftId: string }) {
    return this.salesService.deleteDraft(dto.draftId);
  }

  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.salesService.findOne(id);
  }

  @Get(':id/purchases')
  async findUserPurchases(@Param('id') id: string) {
    return this.salesService.getAllUserPurchases(id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('delete_sales')
  async deleteSale(@Req() req: any, @Param('id') id: string) {
    return this.audit.wrap(
      req,
      { action: 'SALE_DELETED', entity: 'Sale', entityId: id, summary: `Deleted sale ${id}` },
      () => this.salesService.remove(id),
    );
  }

  // @Patch(':id')
  // @HttpCode(HttpStatus.OK)
  // async updateSale(@Param('id') id: string, @Body() updateSaleDto: CreateSaleDto) {
  //   return this.salesService.updateSale(id, updateSaleDto);
  // }

}

const fmt = (v: unknown) => (v == null ? '—' : `UGX ${Number(v).toLocaleString()}`);
