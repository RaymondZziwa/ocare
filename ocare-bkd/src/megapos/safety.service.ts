import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { STARTER_INTERACTIONS } from './interactions.seed';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** "Amoxicillin + Clavulanic acid HCl" → ["amoxicillin", "clavulanic acid"] */
export const ingredientsOf = (generic?: string | null) =>
  String(generic || '')
    .toLowerCase()
    .split(/[;,+/&]| and /)
    .map((g) =>
      g
        .replace(/\b(hydrochloride|hcl|hyclate|maleate|citrate|besylate|besilate|mesylate|tartrate|monohydrate|trihydrate)\b/g, '')
        .replace(/\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|%)\b/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter((g) => g.length > 2);

const pairKey = (a: string, b: string) => (a < b ? [a, b] : [b, a]);

@Injectable()
export class SafetyService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SafetyService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** First start: load the starter interaction list. */
  async onApplicationBootstrap() {
    try {
      if ((await this.prisma.drugInteraction.count()) > 0) return;
      const rows: any[] = [];
      for (const [as, bs, severity, note] of STARTER_INTERACTIONS) {
        for (const a of as) for (const b of bs) {
          if (a === b) continue;
          const [drugA, drugB] = pairKey(a, b);
          rows.push({ drugA, drugB, severity, note });
        }
      }
      await this.prisma.drugInteraction.createMany({ data: rows, skipDuplicates: true });
      this.logger.log(`Loaded ${rows.length} starter drug interactions`);
    } catch (err) {
      this.logger.warn(`Could not load starter interactions: ${(err as Error).message}`);
    }
  }

  /**
   * Checks a cart: the same active ingredient in two different products, known
   * interactions between ingredients, and which lines need a prescription / the register.
   */
  async check(itemIds: string[]) {
    const ids = [...new Set((itemIds || []).filter(Boolean))].slice(0, 200);
    if (!ids.length) return { status: 200, message: 'ok', data: { duplicates: [], interactions: [], prescriptionItems: [], controlledItems: [] } };
    const items = await this.prisma.item.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, genericName: true, requiresPrescription: true, controlled: true },
    });

    const byIngredient = new Map<string, Array<{ id: string; name: string }>>();
    for (const it of items as any[]) {
      for (const g of ingredientsOf(it.genericName)) {
        const list = byIngredient.get(g) || [];
        list.push({ id: it.id, name: it.name });
        byIngredient.set(g, list);
      }
    }
    const duplicates = [...byIngredient.entries()]
      .filter(([, list]) => new Set(list.map((l) => l.id)).size > 1)
      .map(([ingredient, list]) => ({ ingredient, items: list.map((l) => l.name), message: `Two products contain ${ingredient}: ${list.map((l) => l.name).join(' and ')}. Check the patient isn't double-dosing.` }));

    const ingredients = [...byIngredient.keys()];
    const interactions: any[] = [];
    if (ingredients.length > 1) {
      const rules = await this.prisma.drugInteraction.findMany({ where: { drugA: { in: ingredients }, drugB: { in: ingredients } } });
      for (const r of rules as any[]) {
        const aItems = (byIngredient.get(r.drugA) || []).map((x) => x.name);
        const bItems = (byIngredient.get(r.drugB) || []).map((x) => x.name);
        interactions.push({ severity: r.severity, drugA: r.drugA, drugB: r.drugB, items: [...new Set([...aItems, ...bItems])], note: r.note });
      }
      const order = { MAJOR: 0, MODERATE: 1, MINOR: 2 } as Record<string, number>;
      interactions.sort((x, y) => order[x.severity] - order[y.severity]);
    }

    return {
      status: 200,
      message: 'ok',
      data: {
        duplicates,
        interactions,
        prescriptionItems: (items as any[]).filter((i) => i.requiresPrescription || i.controlled).map((i) => ({ id: i.id, name: i.name, controlled: i.controlled })),
        controlledItems: (items as any[]).filter((i) => i.controlled).map((i) => ({ id: i.id, name: i.name })),
        unknownGeneric: (items as any[]).filter((i) => !i.genericName).length,
      },
    };
  }

  // ───── Interactions list (editable) ─────
  async listInteractions(search?: string) {
    const s = search?.trim().toLowerCase();
    const rows = await this.prisma.drugInteraction.findMany({
      where: s ? { OR: [{ drugA: { contains: s } }, { drugB: { contains: s } }, { note: { contains: s } }] } : {},
      orderBy: [{ severity: 'asc' }, { drugA: 'asc' }, { drugB: 'asc' }],
      take: 1000,
    });
    return { status: 200, message: 'ok', data: rows };
  }

  async saveInteraction(dto: { id?: string; drugA: string; drugB: string; severity: 'MAJOR' | 'MODERATE' | 'MINOR'; note: string }) {
    const a = ingredientsOf(dto?.drugA)[0];
    const b = ingredientsOf(dto?.drugB)[0];
    if (!a || !b || a === b) throw new BadRequestException('Enter two different generic names.');
    if (!['MAJOR', 'MODERATE', 'MINOR'].includes(dto.severity)) throw new BadRequestException('Choose how serious it is.');
    if (!dto.note?.trim()) throw new BadRequestException('Add advice for the cashier.');
    const [drugA, drugB] = pairKey(a, b);
    const data = { drugA, drugB, severity: dto.severity, note: dto.note.trim().slice(0, 1000) };
    const row = dto.id
      ? await this.prisma.drugInteraction.update({ where: { id: dto.id }, data })
      : await this.prisma.drugInteraction.upsert({ where: { drugA_drugB: { drugA, drugB } }, create: data, update: data });
    return { status: 200, message: 'Interaction saved', data: row };
  }

  async deleteInteraction(id: string) {
    await this.prisma.drugInteraction.delete({ where: { id } });
    return { status: 200, message: 'Interaction removed' };
  }

  // ───── Prescription / controlled register ─────
  async register(q: { from?: string; to?: string; controlled?: string; search?: string; page?: number }) {
    const page = Math.max(1, Number(q.page) || 1);
    const take = 50;
    const where: any = {};
    if (q.from || q.to) {
      where.createdAt = {};
      if (q.from) where.createdAt.gte = new Date(`${q.from}T00:00:00+03:00`);
      if (q.to) where.createdAt.lte = new Date(`${q.to}T23:59:59.999+03:00`);
    }
    if (q.controlled === 'true') where.hasControlled = true;
    if (q.search?.trim()) {
      const s = q.search.trim();
      where.OR = [{ patientName: { contains: s } }, { prescriber: { contains: s } }, { patientPhone: { contains: s } }, { items: { some: { itemName: { contains: s } } } }, { sale: { saleNumber: { contains: s } } }];
    }
    const [rows, total] = await Promise.all([
      this.prisma.rxDispensing.findMany({
        where,
        include: { items: true, sale: { select: { saleNumber: true, store: { select: { name: true } }, total: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * take,
        take,
      }),
      this.prisma.rxDispensing.count({ where }),
    ]);
    return {
      status: 200,
      message: 'ok',
      data: {
        total,
        page,
        pageSize: take,
        rows: rows.map((r: any) => ({ ...r, hasPhoto: !!r.imagePath, imagePath: undefined })),
      },
    };
  }

  async attachPhoto(id: string, fileName: string) {
    const r = await this.prisma.rxDispensing.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Register entry not found.');
    await this.prisma.rxDispensing.update({ where: { id }, data: { imagePath: fileName, skippedReason: null } });
    return { status: 200, message: 'Prescription photo saved' };
  }

  async photoPath(id: string) {
    const r = await this.prisma.rxDispensing.findUnique({ where: { id }, select: { imagePath: true } });
    if (!r?.imagePath) throw new NotFoundException('No photo for this entry.');
    return r.imagePath;
  }

  // ───── Batch recall ─────
  async recall(batch: string) {
    const q = batch?.trim();
    if (!q || q.length < 2) throw new BadRequestException('Enter a batch number.');
    const batches = await this.prisma.batch.findMany({
      where: { number: { contains: q } },
      select: { id: true, number: true, expiryDate: true, item: { select: { name: true } }, batchInventories: { select: { quantity: true, store: { select: { name: true } } } } },
      take: 20,
    });
    const ids = batches.map((b: any) => b.id);
    const lines = ids.length
      ? await this.prisma.saleItem.findMany({
          where: { batchId: { in: ids }, sale: { status: { notIn: ['CANCELLED', 'FAILED'] } } },
          select: {
            quantity: true,
            batchId: true,
            sale: {
              select: {
                id: true,
                saleNumber: true,
                createdAt: true,
                store: { select: { name: true } },
                employee: { select: { firstName: true, lastName: true } },
                customer: { select: { fullName: true, phone: true } },
                rxDispensing: { select: { patientName: true, patientPhone: true } },
              },
            },
          },
          orderBy: { sale: { createdAt: 'desc' } },
          take: 5000,
        })
      : [];
    const sold = lines.map((l: any) => ({
      batchId: l.batchId,
      quantity: l.quantity,
      saleId: l.sale.id,
      saleNumber: l.sale.saleNumber,
      date: l.sale.createdAt,
      store: l.sale.store?.name,
      cashier: l.sale.employee ? `${l.sale.employee.firstName} ${l.sale.employee.lastName}` : '',
      customer: l.sale.customer?.fullName || l.sale.rxDispensing?.patientName || 'Walk-in',
      phone: l.sale.customer?.phone || l.sale.rxDispensing?.patientPhone || '',
    }));
    return {
      status: 200,
      message: 'ok',
      data: {
        batches: batches.map((b: any) => ({
          id: b.id,
          number: b.number,
          itemName: b.item?.name,
          expiryDate: b.expiryDate,
          inStock: b.batchInventories.map((i: any) => ({ store: i.store?.name, quantity: i.quantity })).filter((i: any) => i.quantity > 0),
          sold: sold.filter((s) => s.batchId === b.id),
          unitsSold: sold.filter((s) => s.batchId === b.id).reduce((a, s) => a + Number(s.quantity), 0),
          customersWithPhone: new Set(sold.filter((s) => s.batchId === b.id && s.phone).map((s) => s.phone)).size,
        })),
      },
    };
  }
}
