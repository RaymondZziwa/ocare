import {
  Body,
  Controller,
  Post,
  Get,
  UseInterceptors,
  UploadedFiles,
  Param,
  Delete,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PermissionsGuard } from 'src/access/permissions.guard';
import { RequirePermission } from 'src/access/require-permission.decorator';
import { AuditService } from 'src/access/audit.service';
import {
  AdjustStockDto,
  ConfirmStockMovementDto,
  CreateStockMovementDto,
  ReceivePurchaseDto,
  RejectStockMovementDto,
} from 'src/dto/stockMovement.dto';
import { StockMovementService } from './stockMovement.service';
import { FilesInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { join, extname } from 'path';
import { PurchaseService } from './restock.service';
import { StockAdjustmentService } from './adjust.service';

@Controller('api/stock-movement')
export class StockMovementController {
  constructor(
    private readonly stockMovementService: StockMovementService,
    private readonly purchaseService: PurchaseService,
    private readonly adjustmentService: StockAdjustmentService,
    private readonly audit: AuditService,
    //private readonly DeliveryNoteService: DeliveryNoteService,
  ) {}

  @Post('create')
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      storage: diskStorage({
        destination: join(process.cwd(), 'uploads/evidence'),
        filename: (req, file, cb) => {
          const uniqueSuffix =
            Date.now() + '-' + Math.round(Math.random() * 1e9);
          const ext = extname(file.originalname);
          cb(null, `mvt-${uniqueSuffix}${ext}`);
        },
      }),
      fileFilter: (req, file, cb) => {
        if (!file.mimetype.match(/\/(jpg|jpeg|png|gif)$/)) {
          cb(new Error('Only image files are allowed!'), false);
        } else {
          cb(null, true);
        }
      },
      limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB per file
    }),
  )
  async create(
    @UploadedFiles() files: Express.Multer.File[],
    @Body() dto: CreateStockMovementDto,
  ) {
    console.log(dto);
    return this.stockMovementService.create(files, dto);
  }

  @Post('draft-restock')
  async saveDraftRestock(@Body() dto: ReceivePurchaseDto) {
    return this.purchaseService.saveDraftRestock(dto);
  }

  @Get('restock-drafts')
  async getAllDraftRestocks() {
    return this.purchaseService.getAllDraftRestocks();
  }

  @Delete('draft-restock/:id')
  async deleteRestockDraft(@Param('id') id: string) {
    return this.purchaseService.deleteRestockDraft(id);
  }

  @Post('restock')
  async restock(@Body() dto: ReceivePurchaseDto) {
    return this.purchaseService.receivePurchase(dto);
  }

  @Post('adjust')
  @UseGuards(JwtAuthGuard, PermissionsGuard)
  @RequirePermission('adjust_stock')
  async adjust(@Req() req: any, @Body() dto: AdjustStockDto) {
    // The signed-in employee is the one who adjusted, whatever the form sent
    if (req.user?.id) dto.adjustedBy = req.user.id;
    const result: any = await this.adjustmentService.adjustStock(dto);
    const lines: any[] = Array.isArray(result?.data) ? result.data : Array.isArray(result?.data?.results) ? result.data.results : [];
    await this.audit.log(req, {
      action: 'STOCK_ADJUSTED',
      entity: 'Store',
      entityId: dto.storeId,
      summary:
        lines.length > 0
          ? lines
              .slice(0, 6)
              .map((l) => `${l.itemName ?? l.itemId}: ${l.previousQuantity ?? l.before ?? '?'} → ${l.newQuantity ?? l.after ?? '?'}`)
              .join('; ') + (lines.length > 6 ? ` (+${lines.length - 6} more)` : '')
          : `Adjusted ${dto.items?.length || 0} item(s)`,
      details: { items: dto.items, results: lines },
    });
    return result;
  }

  @Get('adjust/batches')
  async adjustBatches(@Query('storeId') storeId: string, @Query('itemId') itemId: string) {
    return this.adjustmentService.batchesForAdjustment(storeId, itemId);
  }

  @Get('purchases/all')
  async fetchAllPurchases() {
    return this.purchaseService.getAllPurchases();
  }

  @Post('confirm-transfer')
  async confirm(@Body() dto: ConfirmStockMovementDto) {
    return this.stockMovementService.confirmStockTransfer(dto);
  }

  @Post('reject-transfer')
  async reject(@Body() dto: RejectStockMovementDto) {
    return this.stockMovementService.rejectStockTransfer(dto);
  }

  @Get('fetch-all')
  async fetchAll() {
    return this.stockMovementService.getAllStockMovementRecords();
  }

  @Post('delivery-note/create')
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      storage: diskStorage({
        destination: join(process.cwd(), 'uploads/dns'),
        filename: (req, file, cb) => {
          const uniqueSuffix =
            Date.now() + '-' + Math.round(Math.random() * 1e9);
          const ext = extname(file.originalname);
          cb(null, `dn-${uniqueSuffix}${ext}`);
        },
      }),
      fileFilter: (req, file, cb) => {
        if (!file.mimetype.match(/\/(jpg|jpeg|png|gif)$/)) {
          cb(new Error('Only image files are allowed!'), false);
        } else {
          cb(null, true);
        }
      },
      limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB per file
    }),
  )
  // async createDeliveryNote(
  //   @UploadedFiles() files: Express.Multer.File[],
  //   @Body() dto: CreateDeliveryNoteDto,
  // ) {
  //   return this.DeliveryNoteService.create(files, dto);
  // }
  @Post('resolve-stock-transfer-conflict/:id')
  async resolveConflict(
    @Param('id') id: string,
    @Body() dto: { notes: string },
  ) {
    return this.stockMovementService.resolveStockMvtConflict(id, dto.notes);
  }

  // @Post('delete-dn/:id')
  // async deleteDn(@Param('id') id: string) {
  //   return this.DeliveryNoteService.deleteDeliveryNotes(id);
  // }

  // @Get('fetch-all-dns')
  // async fetchAllDeliveryNotes() {
  //   return this.DeliveryNoteService.getAllDeliveryNotes();
  // }
}
