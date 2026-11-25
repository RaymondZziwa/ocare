import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { AuditService } from 'src/access/audit.service';
import { ExpenseCategoriesService } from './expense-categories.service';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Expenses → Categories */
@Controller('api/expense-categories')
@UseGuards(JwtAuthGuard)
export class ExpenseCategoriesController {
  constructor(
    private readonly categories: ExpenseCategoriesService,
    private readonly audit: AuditService,
  ) {}

  /** ?includeInactive=true to also list hidden ones */
  @Get()
  list(@Query() q: any) {
    return this.categories.list(q);
  }

  @Post()
  async create(@Req() req: any, @Body() body: any) {
    const res = await this.categories.create({ name: body?.name, description: body?.description });
    await this.audit.log(req, { action: 'EXPENSE_CATEGORY_ADDED', entity: 'ExpenseCategory', entityId: res.data.id, summary: res.message });
    return res;
  }

  @Patch(':id')
  async update(@Req() req: any, @Param('id') id: string, @Body() body: any) {
    const res = await this.categories.update(id, { name: body?.name, description: body?.description, isActive: body?.isActive });
    await this.audit.log(req, { action: 'EXPENSE_CATEGORY_CHANGED', entity: 'ExpenseCategory', entityId: id, summary: `Expense category: ${res.data.name}` });
    return res;
  }

  /** ?moveTo=<categoryId> when expenses still use it */
  @Delete(':id')
  async remove(@Req() req: any, @Param('id') id: string, @Query('moveTo') moveTo?: string) {
    const res = await this.categories.remove(id, moveTo || undefined);
    await this.audit.log(req, { action: 'EXPENSE_CATEGORY_DELETED', entity: 'ExpenseCategory', entityId: id, summary: res.message });
    return res;
  }
}
