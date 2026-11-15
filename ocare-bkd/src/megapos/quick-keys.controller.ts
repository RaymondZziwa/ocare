import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from 'src/guards/authGuard.guard';
import { PrismaService } from 'src/prisma/prisma.service';

/** Quick keys: favourite items pinned to the top of the till, plus till safety fields on an item. */
@Controller('api/pos-items')
@UseGuards(JwtAuthGuard)
export class ItemsQuickKeysController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('quick-keys')
  async list() {
    const rows = await this.prisma.item.findMany({
      where: { quickKey: true },
      select: { id: true, name: true, sku: true },
      orderBy: { name: 'asc' },
      take: 60,
    });
    return { status: 200, message: 'ok', data: rows };
  }

  @Patch(':id/quick-key')
  @HttpCode(HttpStatus.OK)
  async toggle(@Param('id') id: string, @Body() dto: { on: boolean }) {
    if (dto?.on) {
      const n = await this.prisma.item.count({ where: { quickKey: true } });
      if (n >= 60) throw new BadRequestException('You can pin up to 60 quick keys. Unpin one first.');
    }
    const item = await this.prisma.item.update({ where: { id }, data: { quickKey: !!dto?.on }, select: { id: true, quickKey: true } });
    return { status: 200, message: dto?.on ? 'Added to quick keys' : 'Removed from quick keys', data: item };
  }

  /** Generic name (for duplicate/interaction checks), controlled flag and barcode. */
  @Patch(':id/safety')
  @HttpCode(HttpStatus.OK)
  async safety(@Param('id') id: string, @Body() dto: { genericName?: string; controlled?: boolean; requiresPrescription?: boolean; barcode?: string }) {
    const data: any = {};
    if (dto.genericName !== undefined) data.genericName = dto.genericName?.trim().slice(0, 190) || null;
    if (dto.controlled !== undefined) data.controlled = !!dto.controlled;
    if (dto.requiresPrescription !== undefined) data.requiresPrescription = !!dto.requiresPrescription;
    if (dto.barcode !== undefined) data.barcode = dto.barcode?.trim().slice(0, 64) || null;
    const item = await this.prisma.item.update({
      where: { id },
      data,
      select: { id: true, genericName: true, controlled: true, requiresPrescription: true, barcode: true },
    });
    return { status: 200, message: 'Saved', data: item };
  }

  // ───── Pack sizes ─────

  @Get(':id/packs')
  async packs(@Param('id') id: string) {
    const item = await this.prisma.item.findUnique({
      where: { id },
      select: { id: true, name: true, unit: { select: { name: true } }, packs: { orderBy: { factor: 'desc' } } },
    });
    if (!item) throw new BadRequestException('Item not found.');
    return { status: 200, message: 'ok', data: item };
  }

  /**
   * Replaces the item's pack sizes. Each: { name, factor } where factor = how much of the base
   * unit one pack is (Tablet of a 100-tablet box = 0.01). Prices blank = worked out from the batch.
   */
  @Put(':id/packs')
  @HttpCode(HttpStatus.OK)
  async savePacks(@Param('id') id: string, @Body() dto: { packs: Array<{ name: string; factor: number; sellingPrice?: number | null; wholesalePrice?: number | null; barcode?: string | null }> }) {
    const item = await this.prisma.item.findUnique({ where: { id }, select: { id: true, unit: { select: { name: true } } } });
    if (!item) throw new BadRequestException('Item not found.');
    const list = (dto?.packs || []).map((p) => ({
      name: String(p.name || '').trim().slice(0, 40),
      factor: Number(p.factor),
      sellingPrice: p.sellingPrice != null && Number(p.sellingPrice) > 0 ? Number(p.sellingPrice) : null,
      wholesalePrice: p.wholesalePrice != null && Number(p.wholesalePrice) > 0 ? Number(p.wholesalePrice) : null,
      barcode: p.barcode ? String(p.barcode).trim().slice(0, 64) : null,
    }));
    if (list.length > 6) throw new BadRequestException('Up to 6 pack sizes per item.');
    const names = new Set<string>();
    for (const p of list) {
      if (!p.name) throw new BadRequestException('Give each pack size a name, e.g. Strip.');
      if (p.name.toLowerCase() === (item.unit?.name || '').toLowerCase()) throw new BadRequestException(`"${p.name}" is already the item's main unit.`);
      if (names.has(p.name.toLowerCase())) throw new BadRequestException(`"${p.name}" is listed twice.`);
      names.add(p.name.toLowerCase());
      if (!(p.factor > 0) || p.factor === 1) throw new BadRequestException(`Say how many "${p.name}" make one ${item.unit?.name || 'unit'}.`);
    }
    await this.prisma.$transaction(async (tx: any) => {
      const existing = await tx.itemPack.findMany({ where: { itemId: id } });
      const keep = new Set(list.map((p) => p.name.toLowerCase()));
      const gone = existing.filter((e: any) => !keep.has(e.name.toLowerCase())).map((e: any) => e.id);
      if (gone.length) await tx.itemPack.deleteMany({ where: { id: { in: gone } } });
      for (const p of list) {
        const hit = existing.find((e: any) => e.name.toLowerCase() === p.name.toLowerCase());
        if (hit) await tx.itemPack.update({ where: { id: hit.id }, data: p });
        else await tx.itemPack.create({ data: { ...p, itemId: id } });
      }
    });
    return { ...(await this.packs(id)), message: 'Pack sizes saved' };
  }
}
