import { Injectable, NotFoundException } from '@nestjs/common';
import { ExpenseCategoriesService } from './expense-categories.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateBranchExpenseDto,
  UpdateBranchExpenseDto,
} from 'src/dto/expenses.dto';

@Injectable()
export class BranchExpenseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly categories: ExpenseCategoriesService,
  ) {}

  async create(dto: CreateBranchExpenseDto) {
    const cat = await this.categories.resolve(dto);
    const { categoryId: _c, category: _n, ...rest } = dto as any;
    const expense = await this.prisma.branchExpense.create({
      data: { ...rest, amount: Number(rest.amount), category: cat.name, categoryId: cat.id },
    });
    return { status: 200, data: expense, message: 'Expense saved' };
  }

  async findAll(id: string) {
    const expenses = await this.prisma.branchExpense.findMany({
      where: { branchId: id },
      include: { branch: true, employee: true, categoryRef: { select: { id: true, name: true } } },
      orderBy: { dateIncurred: 'desc' },
    });

    return {
      status: 200,
      data: expenses,
      message: 'Branch expenses fetched successfully',
    };
  }

  async findOne(id: string) {
    const expense = await this.prisma.branchExpense.findUnique({
      where: { id },
      include: { branch: true, employee: true },
    });
    if (!expense) throw new NotFoundException('Branch expense not found');
    return expense;
  }

  async update(id: string, dto: UpdateBranchExpenseDto) {
    await this.findOne(id); // check existence
    const { categoryId, category, ...rest } = dto as any;
    const data: any = { ...rest };
    if (rest.amount !== undefined) data.amount = Number(rest.amount);
    if (categoryId || category) {
      const cat = await this.categories.resolve({ categoryId, category });
      data.category = cat.name;
      data.categoryId = cat.id;
    }
    const expense = await this.prisma.branchExpense.update({ where: { id }, data });
    return { status: 200, data: expense, message: 'Expense updated' };
  }

  async remove(id: string) {
    await this.findOne(id); // check existence
    await this.prisma.branchExpense.delete({ where: { id } });
    return {
      status: 200,
      data: [],
      message: 'Branch expense deleted successfully',
    };
  }
}
