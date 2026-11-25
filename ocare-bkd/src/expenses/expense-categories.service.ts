import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The categories that used to be fixed in the code — created once so nothing is lost. */
const STARTER: Record<string, string> = {
  RENT: 'Rent',
  UTILITIES: 'Utilities',
  SALARIES: 'Salaries',
  SUPPLIES: 'Supplies',
  MAINTENANCE: 'Maintenance',
  TRANSPORT: 'Transport',
  INSURANCE: 'Insurance',
  MARKETING: 'Marketing',
  TRAINING: 'Training',
  TAXES: 'Taxes',
  MEDICAL_SUPPLIES: 'Medical supplies',
  OFFICE_SUPPLIES: 'Office supplies',
  EQUIPMENT_PURCHASE: 'Equipment purchase',
  EQUIPMENT_REPAIR: 'Equipment repair',
  CLEANING: 'Cleaning',
  SECURITY: 'Security',
  INTERNET: 'Internet',
  WATER: 'Water',
  ELECTRICITY: 'Electricity',
  COMMUNICATION: 'Communication',
  SOFTWARE_SUBSCRIPTIONS: 'Software subscriptions',
  MISCELLANEOUS: 'Miscellaneous',
};

const clean = (s: unknown, max: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

@Injectable()
export class ExpenseCategoriesService implements OnModuleInit {
  private readonly logger = new Logger(ExpenseCategoriesService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** First start: create the starter categories and link existing expenses to them. */
  async onModuleInit() {
    try {
      if ((await this.prisma.expenseCategoryRecord.count()) === 0) {
        await this.prisma.expenseCategoryRecord.createMany({ data: Object.values(STARTER).map((name) => ({ name })), skipDuplicates: true });
      }
      const unlinked = await this.prisma.branchExpense.findMany({ where: { categoryId: null }, select: { category: true }, distinct: ['category'] });
      for (const u of unlinked) {
        const name = STARTER[u.category] || clean(u.category, 100) || 'Miscellaneous';
        const cat = await this.prisma.expenseCategoryRecord.upsert({ where: { name }, create: { name }, update: {} });
        await this.prisma.branchExpense.updateMany({ where: { categoryId: null, category: u.category }, data: { categoryId: cat.id, category: cat.name } });
      }
    } catch (err) {
      this.logger.warn(`Expense categories not set up yet (run the database migration): ${(err as Error).message}`);
    }
  }

  async list(q: { includeInactive?: string }) {
    const cats = await this.prisma.expenseCategoryRecord.findMany({
      where: q.includeInactive === 'true' ? {} : { isActive: true },
      orderBy: { name: 'asc' },
    });
    const monthStart = new Date(new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 7) + '-01T00:00:00+03:00');
    const [all, month] = await Promise.all([
      this.prisma.branchExpense.groupBy({ by: ['categoryId'], _count: { _all: true }, _sum: { amount: true } }),
      this.prisma.branchExpense.groupBy({ by: ['categoryId'], where: { dateIncurred: { gte: monthStart } }, _sum: { amount: true } }),
    ]);
    const used = new Map(all.map((g: any) => [g.categoryId, g]));
    const thisMonth = new Map(month.map((g: any) => [g.categoryId, Number(g._sum.amount || 0)]));
    return {
      status: 200,
      message: 'Expense categories fetched successfully',
      data: cats.map((c: any) => ({
        ...c,
        expenseCount: (used.get(c.id) as any)?._count?._all || 0,
        totalAmount: Number((used.get(c.id) as any)?._sum?.amount || 0),
        thisMonth: thisMonth.get(c.id) || 0,
      })),
    };
  }

  async create(dto: { name?: string; description?: string }) {
    const name = clean(dto.name, 100);
    if (!name) throw new BadRequestException('Enter the category name.');
    const exists = await this.prisma.expenseCategoryRecord.findFirst({ where: { name } });
    if (exists) {
      if (!exists.isActive) {
        const back = await this.prisma.expenseCategoryRecord.update({ where: { id: exists.id }, data: { isActive: true, description: clean(dto.description, 255) || exists.description } });
        return { status: 200, data: back, message: `"${name}" is back in the list.` };
      }
      throw new BadRequestException(`There is already a category called "${name}".`);
    }
    const cat = await this.prisma.expenseCategoryRecord.create({ data: { name, description: clean(dto.description, 255) || null } });
    return { status: 200, data: cat, message: `Category "${name}" added.` };
  }

  async update(id: string, dto: { name?: string; description?: string; isActive?: boolean }) {
    const cat = await this.prisma.expenseCategoryRecord.findUnique({ where: { id } });
    if (!cat) throw new NotFoundException('Category not found.');
    const name = dto.name !== undefined ? clean(dto.name, 100) : cat.name;
    if (!name) throw new BadRequestException('Enter the category name.');
    if (name !== cat.name) {
      const clash = await this.prisma.expenseCategoryRecord.findFirst({ where: { name, NOT: { id } } });
      if (clash) throw new BadRequestException(`There is already a category called "${name}".`);
    }
    const updated = await this.prisma.$transaction(async (tx: any) => {
      const u = await tx.expenseCategoryRecord.update({
        where: { id },
        data: {
          name,
          ...(dto.description !== undefined ? { description: clean(dto.description, 255) || null } : {}),
          ...(dto.isActive !== undefined ? { isActive: !!dto.isActive } : {}),
        },
      });
      // Renaming: existing expenses show the new name too (reports group by it)
      if (name !== cat.name) await tx.branchExpense.updateMany({ where: { categoryId: id }, data: { category: name } });
      return u;
    });
    return { status: 200, data: updated, message: 'Category updated.' };
  }

  /** Deletes a category. If expenses use it, they must be moved to another category first (moveTo). */
  async remove(id: string, moveTo?: string) {
    const cat = await this.prisma.expenseCategoryRecord.findUnique({ where: { id } });
    if (!cat) throw new NotFoundException('Category not found.');
    const used = await this.prisma.branchExpense.count({ where: { categoryId: id } });
    if (used && !moveTo) {
      throw new BadRequestException(`${used} expense(s) use "${cat.name}". Choose a category to move them to, or hide it instead.`);
    }
    await this.prisma.$transaction(async (tx: any) => {
      if (used) {
        if (moveTo === id) throw new BadRequestException('Choose a different category to move the expenses to.');
        const target = await tx.expenseCategoryRecord.findUnique({ where: { id: moveTo } });
        if (!target) throw new NotFoundException('The category to move to was not found.');
        await tx.branchExpense.updateMany({ where: { categoryId: id }, data: { categoryId: target.id, category: target.name } });
      }
      await tx.expenseCategoryRecord.delete({ where: { id } });
    });
    return { status: 200, data: { id }, message: used ? `Deleted "${cat.name}" and moved ${used} expense(s).` : `Deleted "${cat.name}".` };
  }

  /** The category to save on an expense, from an id or (older screens) a name. */
  async resolve(input: { categoryId?: string; category?: string }) {
    if (input.categoryId) {
      const c = await this.prisma.expenseCategoryRecord.findUnique({ where: { id: input.categoryId } });
      if (!c) throw new BadRequestException('That expense category no longer exists.');
      return c;
    }
    const raw = clean(input.category, 100);
    if (!raw) throw new BadRequestException('Choose the expense category.');
    const name = STARTER[raw] || raw;
    const c = await this.prisma.expenseCategoryRecord.findFirst({ where: { name } });
    if (!c) throw new BadRequestException(`There is no expense category called "${raw}".`);
    return c;
  }
}
