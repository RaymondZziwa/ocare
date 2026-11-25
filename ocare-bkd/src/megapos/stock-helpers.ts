import { BadRequestException, NotFoundException } from '@nestjs/common';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Changes how much of one batch a store holds, keeps the store's item total
 * (ProductInventory) in step and writes the stock movement record — the same rules
 * as Stock Adjustments. Use inside a Prisma transaction.
 */
export async function changeBatchStock(
  tx: any,
  p: { storeId: string; batchId: string; set?: number; delta?: number; employeeId: string; source: string; description: string },
) {
  const batch = await tx.batch.findUnique({ where: { id: p.batchId }, include: { item: { select: { id: true, name: true, unitId: true } } } });
  if (!batch) throw new NotFoundException('Batch not found.');
  let inv = await tx.batchInventory.findUnique({ where: { batchId_storeId: { batchId: p.batchId, storeId: p.storeId } } });
  const previous = inv?.quantity ?? 0;
  const next = p.set !== undefined ? p.set : previous + (p.delta ?? 0);
  if (!Number.isFinite(next) || next < 0) {
    throw new BadRequestException(`Only ${previous} of "${batch.item.name}" (batch ${batch.number}) in stock.`);
  }
  const difference = next - previous;
  if (difference === 0) return { previous, next, difference, item: batch.item, batch };

  if (inv) await tx.batchInventory.update({ where: { id: inv.id }, data: { quantity: next } });
  else inv = await tx.batchInventory.create({ data: { batchId: p.batchId, storeId: p.storeId, quantity: next } });

  const all = await tx.batchInventory.findMany({ where: { storeId: p.storeId, batch: { itemId: batch.itemId } }, select: { quantity: true } });
  const total = all.reduce((a: number, r: any) => a + Number(r.quantity || 0), 0);
  const unitId = batch.item.unitId;
  const pi = await tx.productInventory.findUnique({ where: { itemId_storeId_unitId: { itemId: batch.itemId, storeId: p.storeId, unitId } } });
  if (pi) await tx.productInventory.update({ where: { id: pi.id }, data: { qty: total } });
  else await tx.productInventory.create({ data: { itemId: batch.itemId, storeId: p.storeId, unitId, qty: total } });

  await tx.inventoryRecord.create({
    data: {
      category: 'Adjustment',
      itemId: batch.itemId,
      batchId: batch.id,
      storeId: p.storeId,
      unitId,
      initiatedQty: previous,
      qty: difference,
      remainingQuantity: next,
      source: p.source,
      description: p.description.slice(0, 190),
      recordedBy: p.employeeId,
    },
  });
  return { previous, next, difference, item: batch.item, batch };
}

/** Kampala calendar date (YYYY-MM-DD) of an instant. */
export const kampalaDate = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
export const kampalaHour = (d: Date) => new Date(d.getTime() + 3 * 3600_000).getUTCHours();
export const num = (v: any) => Number(v ?? 0) || 0;
