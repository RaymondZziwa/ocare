import { Module } from '@nestjs/common';
import { OperationsModule } from 'src/operations/operations.module';
import { SalesModule } from 'src/sales/sales.module';
import { BrandingService } from './branding.service';
import { BrandingController } from './branding.controller';
import { ImportService } from './import.service';
import { ImportController } from './import.controller';
import { ShiftsService } from './shifts.service';
import { ShiftsController } from './shifts.controller';
import { OwnerReportService } from './owner-report.service';
import { OwnerReportController } from './owner-report.controller';
import { SafetyService } from './safety.service';
import { SafetyController } from './safety.controller';
import { PosMomoService } from './pos-momo.service';
import { PosMomoController } from './pos-momo.controller';
import { SessionController } from './session.controller';
import { ItemsQuickKeysController } from './quick-keys.controller';
import { PurchaseOrdersService } from './purchase-orders.service';
import { PurchaseOrdersController } from './purchase-orders.controller';
import { FinanceModule } from 'src/finance/finance.module';
import { ProfitService } from './profit.service';
import { ExpiryService } from './expiry.service';
import { StockCountService } from './stock-count.service';
import { AssistantService } from './assistant.service';
import { ExpiryController, ProfitController, StockCountController } from './insights.controller';
import { AssistantController } from './assistant.controller';

/**
 * MegaPOS features: branding/customisation, Excel import, cash shifts, the owner's
 * evening email, till safety checks (interactions, Rx register, recalls) and
 * mobile money at the till with its wallet.
 */
@Module({
  imports: [OperationsModule, SalesModule, FinanceModule],
  controllers: [
    BrandingController,
    ImportController,
    ShiftsController,
    OwnerReportController,
    SafetyController,
    PosMomoController,
    SessionController,
    ItemsQuickKeysController,
    PurchaseOrdersController,
    ProfitController,
    ExpiryController,
    StockCountController,
    AssistantController,
  ],
  providers: [
    BrandingService,
    ImportService,
    ShiftsService,
    OwnerReportService,
    SafetyService,
    PosMomoService,
    PurchaseOrdersService,
    ProfitService,
    ExpiryService,
    StockCountService,
    AssistantService,
  ],
  exports: [BrandingService],
})
export class MegaposModule {}
