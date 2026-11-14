import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { loadStaffContext } from './permissions.guard';

export interface AuditEntry {
  action: string; // e.g. REFUND_ISSUED, STOCK_ADJUSTED, SALE_EDITED
  entity: string; // e.g. Sale, ShopSale, Item, Prescription
  entityId?: string | null;
  summary: string;
  details?: any;
}

/** Append-only record of who did what on sensitive actions. Never throws. */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async log(req: any, entry: AuditEntry) {
    try {
      const staff = req ? await loadStaffContext(this.prisma, req) : null;
      const ip = (req?.headers?.['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req?.ip || null;
      await this.prisma.auditLog.create({
        data: {
          employeeId: staff?.id || req?.user?.id || null,
          employeeName: staff?.name || null,
          roleName: staff?.roleName || null,
          action: entry.action,
          entity: entry.entity,
          entityId: entry.entityId ?? null,
          summary: entry.summary.slice(0, 500),
          details: entry.details === undefined ? undefined : JSON.parse(JSON.stringify(entry.details)),
          ip,
        },
      });
    } catch (err) {
      this.logger.warn(`Audit log failed (${entry.action}): ${(err as Error).message}`);
    }
  }

  /** Runs the action, then logs it only if it succeeded. */
  async wrap<T>(req: any, entry: AuditEntry | ((result: T) => AuditEntry), run: () => Promise<T>): Promise<T> {
    const result = await run();
    await this.log(req, typeof entry === 'function' ? entry(result) : entry);
    return result;
  }

  async list(q: { from?: string; to?: string; action?: string; employeeId?: string; search?: string; page?: number; pageSize?: number }) {
    const page = Math.max(1, Number(q.page) || 1);
    const pageSize = Math.min(200, Math.max(10, Number(q.pageSize) || 50));
    const where: any = {};
    if (q.from || q.to) {
      where.createdAt = {};
      if (q.from) where.createdAt.gte = new Date(`${q.from}T00:00:00+03:00`);
      if (q.to) where.createdAt.lte = new Date(`${q.to}T23:59:59.999+03:00`);
    }
    if (q.action) where.action = q.action;
    if (q.employeeId) where.employeeId = q.employeeId;
    if (q.search?.trim()) {
      const s = q.search.trim();
      where.OR = [{ summary: { contains: s } }, { employeeName: { contains: s } }, { entityId: { contains: s } }];
    }
    const [rows, total, actions] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({ distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' } }),
    ]);
    return {
      status: 200,
      message: 'Audit log fetched',
      data: { rows, total, page, pageSize, actions: actions.map((a: { action: string }) => a.action) },
    };
  }
}
