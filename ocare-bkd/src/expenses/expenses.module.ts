import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { BranchExpenseController } from './expenses.controller';
import { BranchExpenseService } from './expenses.service';
import { ExpenseCategoriesService } from './expense-categories.service';
import { ExpenseCategoriesController } from './expense-categories.controller';
import { ConfigModule } from '@nestjs/config';
import { HttpModule } from '@nestjs/axios';

@Module({
  imports: [PrismaModule, ConfigModule, HttpModule],
  providers: [BranchExpenseService, ExpenseCategoriesService],
  controllers: [BranchExpenseController, ExpenseCategoriesController],
})
export class BranchExpenseModule {}
