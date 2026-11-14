import { Module } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { OperationsController } from './operations.controller';
import { StockAlertsService } from './stock-alerts.service';
import { CloseOutService } from './close-out.service';

/** Stock alerts (expiry, low stock, reorder suggestions) and the daily close-out. */
@Module({
  controllers: [OperationsController],
  providers: [PrismaService, StockAlertsService, CloseOutService],
})
export class OperationsModule {}
