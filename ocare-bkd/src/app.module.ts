import { Module } from '@nestjs/common';
import { WebAppModule } from './web-app/webApp.module';
import { ConfigModule } from '@nestjs/config';
import { FinanceModule } from './finance/finance.module';
import { CompanyModule } from './company-profile/profile.module';
import { InventoryModule } from './inventory/inventory.module';
import { AuthModule } from './auth/auth.module';
import { BranchModule } from './branches/branch.module';
import { HumanResourceModule } from './humanResource/humanResource.module';
import { BranchExpenseModule } from './expenses/expenses.module';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'path';
import { SalesModule } from './sales/sales.module';
import { ReportsModule } from './reports/reports.module';
import { RoleModule } from './roles/roles.module';
import { MobileModule } from './mobile/mobile.module';
import { AccessModule } from './access/access.module';
import { OperationsModule } from './operations/operations.module';
import { PrismaModule } from './prisma/prisma.module';
import { MegaposModule } from './megapos/megapos.module';
@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(process.cwd(), 'uploads'),
      serveRoot: '/uploads/',
      serveStaticOptions: {
        index: false,
        redirect: false,
      },
    }),
    ConfigModule.forRoot({
      isGlobal: true, // Makes ConfigService available everywhere without re-importing
    }),
    PrismaModule, // one shared database client for the whole app
    AuthModule,
    WebAppModule,
    FinanceModule,
    CompanyModule,
    InventoryModule,
    BranchModule,
    HumanResourceModule,
    BranchExpenseModule,
    SalesModule,
    ReportsModule,
    RoleModule,
    MobileModule,
    AccessModule,
    OperationsModule,
    MegaposModule,
  ],
})
export class AppModule {}
