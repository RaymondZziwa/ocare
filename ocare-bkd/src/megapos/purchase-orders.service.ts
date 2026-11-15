import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { PrismaService } from 'src/prisma/prisma.service';
import { StockAlertsService } from 'src/operations/stock-alerts.service';
import { BrandingService } from './branding.service';

/* eslint-disable @typescript-eslint/no-explicit-any */

const num = (v: any) => Number(v ?? 0) || 0;
const ugx = (n: number) => `UGX ${Math.round(n).toLocaleString('en-UG')}`;
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const supplierName = (s: any) => (s ? s.businessName || `${s.firstName || ''} ${s.lastName || ''}`.trim() : '');
/** Placeholder emails made for suppliers imported without one. */
const realEmail = (e?: string | null) => !!e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && !/@noemail\./i.test(e);

export interface OrderLineInput {
  itemId: string;
  quantity: number;
  unitCost?: number;
  note?: string;
}

export interface ReceiveLineInput {
  orderItemId?: string;
  itemId: string;
  quantity: number;
  batchNumber: string;
  expiryDate: string;
  buyingPrice: number;
  sellingPrice: number;
  wholesalePrice?: number;
  barcode?: string;
}

/**
 * Purchase orders: built from the reorder suggestions (or by hand), sent to the supplier on
 * WhatsApp or email, then received against — each delivered line with its batch, expiry and
 * cost goes straight into stock.
 */
@Injectable()
export class PurchaseOrdersService {
  private readonly logger = new Logger(PurchaseOrdersService.name);
  private resend: Resend | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly alerts: StockAlertsService,
    private readonly branding: BrandingService,
    private readonly config: ConfigService,
  ) {
    const key = this.config.get<string>('RESEND_API_KEY');
    if (key) this.resend = new Resend(key);
  }

  private include = {
    supplier: true,
    store: { select: { id: true, name: true } },
    createdBy: { select: { firstName: true, lastName: true } },
    items: { include: { item: { select: { id: true, name: true, sku: true, barcode: true, unit: { select: { name: true } } } } }, orderBy: { id: 'asc' } },
    purchases: { select: { id: true, invoiceNumber: true, invoiceDate: true, createdAt: true } },
  } as const;

  private present(o: any) {
    return {
      ...o,
      total: num(o.total),
      supplierName: supplierName(o.supplier),
      createdByName: o.createdBy ? `${o.createdBy.firstName} ${o.createdBy.lastName}`.trim() : '',
      items: (o.items || []).map((i: any) => ({
        ...i,
        unitCost: num(i.unitCost),
        lineTotal: Math.round(num(i.unitCost) * i.quantity),
        outstanding: Math.max(0, Math.round((i.quantity - i.receivedQty) * 1000) / 1000),
        itemName: i.item?.name,
        unitName: i.item?.unit?.name,
      })),
    };
  }

  private async nextNumber() {
    const year = new Date().getFullYear();
    const last = await this.prisma.purchaseOrder.findFirst({ where: { number: { startsWith: `PO-${year}-` } }, orderBy: { number: 'desc' }, select: { number: true } });
    const n = last ? Number(last.number.split('-')[2]) + 1 : 1;
    return `PO-${year}-${String(n).padStart(4, '0')}`;
  }

  private cleanLines(lines: OrderLineInput[]) {
    const out = (lines || [])
      .map((l) => ({ itemId: String(l.itemId), quantity: Number(l.quantity), unitCost: Math.max(0, Number(l.unitCost) || 0), note: l.note?.trim().slice(0, 200) || null }))
      .filter((l) => l.itemId && l.quantity > 0);
    if (!out.length) throw new BadRequestException('Add at least one item with a quantity.');
    if (out.length > 300) throw new BadRequestException('Up to 300 lines per order.');
    return out;
  }

  /** Reorder suggestions grouped by each item's last supplier. */
  async suggestions(storeId?: string) {
    const r: any = await this.alerts.reorder({ storeId });
    const groups = new Map<string, any>();
    for (const row of r.rows) {
      const key = row.supplierId || 'none';
      const g = groups.get(key) || { supplierId: row.supplierId, supplierName: row.supplierName || 'No supplier yet', lines: [], estimatedCost: 0 };
      const qty = row.suggestedQty > 0 ? row.suggestedQty : Math.max(1, row.alertLevel || 1);
      g.lines.push({ itemId: row.itemId, itemName: row.itemName, unit: row.unit, current: row.current, status: row.status, quantity: qty, unitCost: row.lastUnitCost || 0, daysOfCover: row.daysOfCover });
      g.estimatedCost += Math.round((row.lastUnitCost || 0) * qty);
      groups.set(key, g);
    }
    return { status: 200, message: 'ok', data: [...groups.values()].sort((a, b) => (a.supplierId ? 0 : 1) - (b.supplierId ? 0 : 1) || b.lines.length - a.lines.length) };
  }

  async list(q: { status?: string; supplierId?: string }) {
    const rows = await this.prisma.purchaseOrder.findMany({
      where: { ...(q.status ? { status: q.status as any } : {}), ...(q.supplierId ? { supplierId: q.supplierId } : {}) },
      include: { supplier: true, store: { select: { name: true } }, _count: { select: { items: true } } },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    return { status: 200, message: 'ok', data: rows.map((o: any) => ({ ...o, total: num(o.total), supplierName: supplierName(o.supplier), lines: o._count.items })) };
  }

  async get(id: string) {
    const o = await this.prisma.purchaseOrder.findUnique({ where: { id }, include: this.include });
    if (!o) throw new NotFoundException('Purchase order not found.');
    return { status: 200, message: 'ok', data: this.present(o) };
  }

  async create(employeeId: string, dto: { supplierId: string; storeId: string; notes?: string; expectedDate?: string; items: OrderLineInput[] }) {
    if (!dto?.supplierId) throw new BadRequestException('Choose the supplier.');
    if (!dto?.storeId) throw new BadRequestException('Choose the store the delivery goes to.');
    const lines = this.cleanLines(dto.items);
    const total = lines.reduce((a, l) => a + l.unitCost * l.quantity, 0);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const o = await this.prisma.purchaseOrder.create({
          data: {
            number: await this.nextNumber(),
            supplierId: dto.supplierId,
            storeId: dto.storeId,
            notes: dto.notes?.trim() || null,
            expectedDate: dto.expectedDate ? new Date(`${dto.expectedDate.slice(0, 10)}T12:00:00+03:00`) : null,
            createdById: employeeId,
            total: Math.round(total),
            items: { create: lines },
          },
          include: this.include,
        });
        return { status: 200, message: `Order ${o.number} created`, data: this.present(o) };
      } catch (err: any) {
        if (err?.code !== 'P2002') throw err; // two orders numbered at once: try the next number
      }
    }
    throw new BadRequestException('Could not number the order. Try again.');
  }

  async update(id: string, dto: { supplierId?: string; storeId?: string; notes?: string; expectedDate?: string | null; items?: OrderLineInput[] }) {
    const o = await this.prisma.purchaseOrder.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Purchase order not found.');
    if (!['DRAFT', 'SENT'].includes(o.status)) throw new BadRequestException('Only draft or sent orders can be changed.');
    const data: any = {};
    if (dto.supplierId) data.supplierId = dto.supplierId;
    if (dto.storeId) data.storeId = dto.storeId;
    if (dto.notes !== undefined) data.notes = dto.notes?.trim() || null;
    if (dto.expectedDate !== undefined) data.expectedDate = dto.expectedDate ? new Date(`${dto.expectedDate.slice(0, 10)}T12:00:00+03:00`) : null;
    await this.prisma.$transaction(async (tx: any) => {
      if (dto.items) {
        const lines = this.cleanLines(dto.items);
        await tx.purchaseOrderItem.deleteMany({ where: { orderId: id } });
        await tx.purchaseOrderItem.createMany({ data: lines.map((l) => ({ ...l, orderId: id })) });
        data.total = Math.round(lines.reduce((a, l) => a + l.unitCost * l.quantity, 0));
      }
      await tx.purchaseOrder.update({ where: { id }, data });
    });
    return { ...(await this.get(id)), message: 'Order saved' };
  }

  async cancel(id: string) {
    const o = await this.prisma.purchaseOrder.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Purchase order not found.');
    if (o.status === 'RECEIVED') throw new BadRequestException('This order was already received.');
    await this.prisma.purchaseOrder.update({ where: { id }, data: { status: 'CANCELLED' } });
    return { ...(await this.get(id)), message: 'Order cancelled' };
  }

  // ───── Sending ─────

  /** Plain-text order for WhatsApp/SMS. */
  private async messageText(o: any) {
    const b: any = (await this.branding.publicBranding()).data;
    const lines = o.items.map((i: any, n: number) => `${n + 1}. ${i.itemName} — ${i.quantity} ${i.unitName || ''}`.trim());
    return [
      `*Purchase order ${o.number}*`,
      `From: ${b.name}${b.tel1 ? ` (${b.tel1})` : ''}`,
      `To: ${o.supplierName}`,
      `Deliver to: ${o.store?.name}${b.location ? `, ${b.location}` : ''}`,
      o.expectedDate ? `Needed by: ${new Date(o.expectedDate).toLocaleDateString('en-UG', { day: 'numeric', month: 'short', year: 'numeric' })}` : '',
      '',
      ...lines,
      '',
      o.notes ? `Notes: ${o.notes}` : '',
      'Please confirm availability and prices, and include batch numbers and expiry dates on the invoice. Thank you.',
    ]
      .filter((l, i, arr) => l !== '' || arr[i - 1] !== '')
      .join('\n');
  }

  private async html(o: any) {
    const b: any = (await this.branding.publicBranding()).data;
    const rows = o.items
      .map(
        (i: any, n: number) =>
          `<tr><td style="padding:6px 8px;border-bottom:1px solid #e5e7eb">${n + 1}</td><td style="padding:6px 8px;border-bottom:1px solid #e5e7eb">${esc(i.itemName)}</td><td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${i.quantity} ${esc(i.unitName || '')}</td><td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right">${i.unitCost ? ugx(i.unitCost) : ''}</td></tr>`,
      )
      .join('');
    return `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:auto;color:#111827">
      <div style="background:${esc(b.primaryColor)};color:#fff;padding:16px 20px;border-radius:12px 12px 0 0"><div style="font-size:18px;font-weight:700">${esc(b.name)}</div><div style="opacity:.8">Purchase order ${esc(o.number)}</div></div>
      <div style="border:1px solid #e5e7eb;border-top:0;padding:18px 20px;border-radius:0 0 12px 12px">
      <p>Dear ${esc(o.supplierName)},</p><p>Please supply the following${o.expectedDate ? ` by <b>${esc(new Date(o.expectedDate).toLocaleDateString('en-UG', { day: 'numeric', month: 'short', year: 'numeric' }))}</b>` : ''}, delivered to <b>${esc(o.store?.name)}</b>${b.location ? `, ${esc(b.location)}` : ''}.</p>
      <table style="width:100%;border-collapse:collapse;font-size:14px"><thead><tr style="background:#f3f4f6;text-align:left"><th style="padding:6px 8px">#</th><th style="padding:6px 8px">Item</th><th style="padding:6px 8px;text-align:right">Quantity</th><th style="padding:6px 8px;text-align:right">Last price</th></tr></thead><tbody>${rows}</tbody></table>
      ${o.notes ? `<p><b>Notes:</b> ${esc(o.notes)}</p>` : ''}
      <p>Please confirm availability and prices, and show batch numbers and expiry dates on the invoice.</p>
      <p>Thank you,<br>${esc(b.name)}${b.tel1 ? `<br>${esc(b.tel1)}` : ''}${b.email ? `<br>${esc(b.email)}` : ''}</p></div></div>`;
  }

  /** Marks the order sent. WhatsApp: returns the text + a wa.me link (opened on the till). Email: sends it. */
  async send(id: string, via: 'whatsapp' | 'email' | 'printed', emailTo?: string) {
    const o: any = (await this.get(id)).data;
    if (o.status === 'CANCELLED' || o.status === 'RECEIVED') throw new BadRequestException('This order is closed.');
    const text = await this.messageText(o);
    let message = 'Order marked as sent';
    let whatsappUrl: string | null = null;
    if (via === 'whatsapp') {
      const phone = String(o.supplier?.contact || '').replace(/\D/g, '').replace(/^0/, '256');
      whatsappUrl = `https://wa.me/${/^256\d{9}$/.test(phone) ? phone : ''}?text=${encodeURIComponent(text)}`;
      message = 'WhatsApp opened with the order';
    } else if (via === 'email') {
      const to = (emailTo || o.supplier?.email || '').trim();
      if (!realEmail(to)) throw new BadRequestException("Enter the supplier's email address.");
      const from = this.config.get<string>('FROM_EMAIL');
      if (!this.resend || !from) throw new BadRequestException('Email is not set up on the server (RESEND_API_KEY and FROM_EMAIL).');
      const b: any = (await this.branding.publicBranding()).data;
      const { error } = await this.resend.emails.send({
        from: `${b.name || b.brandName} <${from.replace(/^.*<|>.*$/g, '')}>`,
        to: [to],
        ...(realEmail(b.email) ? { replyTo: b.email } : {}),
        subject: `Purchase order ${o.number} from ${b.name}`,
        html: await this.html(o),
        text,
      } as any);
      if (error) throw new BadRequestException(`Email failed: ${error.message}`);
      message = `Order emailed to ${to}`;
    }
    await this.prisma.purchaseOrder.update({
      where: { id },
      data: { sentAt: new Date(), sentVia: via, ...(o.status === 'DRAFT' ? { status: 'SENT' } : {}) },
    });
    return { status: 200, message, data: { ...(await this.get(id)).data, whatsappUrl, text } };
  }

  // ───── Receiving ─────

  /**
   * Goods received against the order: each line becomes a batch (number, expiry, cost, prices)
   * in the order's store. Records a Purchase (supplier invoice) linked to the order.
   */
  async receive(id: string, employeeId: string, dto: { invoiceNumber: string; invoiceDate?: string; notes?: string; lines: ReceiveLineInput[] }) {
    const o: any = await this.prisma.purchaseOrder.findUnique({ where: { id }, include: { items: true, supplier: true } });
    if (!o) throw new NotFoundException('Purchase order not found.');
    if (o.status === 'CANCELLED' || o.status === 'RECEIVED') throw new BadRequestException('This order is closed.');
    const invoiceNumber = dto?.invoiceNumber?.trim();
    if (!invoiceNumber) throw new BadRequestException("Enter the supplier's invoice or delivery note number.");
    const lines = (dto.lines || []).filter((l) => Number(l.quantity) > 0);
    if (!lines.length) throw new BadRequestException('Enter what was delivered.');
    const problems: string[] = [];
    lines.forEach((l, i) => {
      const at = `Line ${i + 1}`;
      if (!l.itemId) problems.push(`${at}: choose the item`);
      if (!l.batchNumber?.trim()) problems.push(`${at}: batch number`);
      if (!l.expiryDate || Number.isNaN(Date.parse(l.expiryDate))) problems.push(`${at}: expiry date`);
      if (!(Number(l.buyingPrice) >= 0)) problems.push(`${at}: buying price`);
      if (!(Number(l.sellingPrice) > 0)) problems.push(`${at}: selling price`);
    });
    if (problems.length) throw new BadRequestException(`Missing: ${problems.slice(0, 6).join('; ')}`);
    const dup = await this.prisma.purchase.findFirst({ where: { supplierId: o.supplierId, invoiceNumber } });
    if (dup) throw new BadRequestException(`Invoice ${invoiceNumber} from this supplier was already received.`);

    const items = await this.prisma.item.findMany({ where: { id: { in: [...new Set(lines.map((l) => l.itemId))] } }, select: { id: true, unitId: true, name: true } });
    const itemMap = new Map(items.map((i: any) => [i.id, i]));
    if (items.length !== new Set(lines.map((l) => l.itemId)).size) throw new BadRequestException('An item on the delivery no longer exists.');
    const generic = (await this.prisma.brand.findFirst({ where: { name: 'Generic' } })) || (await this.prisma.brand.create({ data: { name: 'Generic' } }));

    const purchase = await this.prisma.$transaction(
      async (tx: any) => {
        const p = await tx.purchase.create({
          data: {
            supplierId: o.supplierId,
            storeId: o.storeId,
            receivedBy: employeeId,
            invoiceNumber,
            invoiceDate: dto.invoiceDate ? new Date(`${dto.invoiceDate.slice(0, 10)}T12:00:00+03:00`) : new Date(),
            notes: [dto.notes?.trim(), `Received against ${o.number}`].filter(Boolean).join(' · '),
            purchaseOrderId: o.id,
          },
        });
        const touched = new Set<string>();
        for (const l of lines) {
          const item: any = itemMap.get(l.itemId);
          const qty = Number(l.quantity);
          const expiryDate = new Date(`${String(l.expiryDate).slice(0, 10)}T12:00:00+03:00`);
          const batch = await tx.batch.upsert({
            where: { itemId_number: { itemId: l.itemId, number: l.batchNumber.trim() } },
            create: {
              itemId: l.itemId,
              number: l.batchNumber.trim(),
              expiryDate,
              brandId: generic.id,
              buyingPrice: Number(l.buyingPrice),
              sellingPrice: Number(l.sellingPrice),
              wholesalePrice: Number(l.wholesalePrice) || Number(l.sellingPrice),
              ...(l.barcode ? { barcode: l.barcode.trim() } : {}),
            },
            update: {
              expiryDate,
              buyingPrice: Number(l.buyingPrice),
              sellingPrice: Number(l.sellingPrice),
              wholesalePrice: Number(l.wholesalePrice) || Number(l.sellingPrice),
            },
          });
          const before = await tx.batchInventory.findUnique({ where: { batchId_storeId: { batchId: batch.id, storeId: o.storeId } } });
          await tx.batchInventory.upsert({
            where: { batchId_storeId: { batchId: batch.id, storeId: o.storeId } },
            create: { batchId: batch.id, storeId: o.storeId, quantity: qty },
            update: { quantity: { increment: qty } },
          });
          await tx.purchaseItem.create({
            data: {
              purchaseId: p.id,
              itemId: l.itemId,
              batchId: batch.id,
              unitId: item.unitId,
              quantity: qty,
              buyingPrice: Number(l.buyingPrice),
              sellingPrice: Number(l.sellingPrice),
              wholesalePrice: Number(l.wholesalePrice) || Number(l.sellingPrice),
            },
          });
          await tx.inventoryRecord.create({
            data: {
              category: 'Restock',
              supplierId: o.supplierId,
              itemId: l.itemId,
              batchId: batch.id,
              storeId: o.storeId,
              unitId: item.unitId,
              qty,
              initiatedQty: before?.quantity ?? 0,
              remainingQuantity: (before?.quantity ?? 0) + qty,
              source: supplierName(o.supplier) || 'Supplier',
              description: `${o.number} · invoice ${invoiceNumber}`,
              recordedBy: employeeId,
            },
          });
          await tx.item.update({ where: { id: l.itemId }, data: { sellingPrice: Number(l.sellingPrice) } });
          // Count it against the order line (by line id, else the first open line for that item)
          const line =
            o.items.find((x: any) => x.id === l.orderItemId) || o.items.find((x: any) => x.itemId === l.itemId && x.receivedQty < x.quantity) || o.items.find((x: any) => x.itemId === l.itemId);
          if (line) {
            line.receivedQty += qty;
            await tx.purchaseOrderItem.update({ where: { id: line.id }, data: { receivedQty: { increment: qty } } });
          }
          touched.add(l.itemId);
        }
        // Store totals = sum of batch quantities
        for (const itemId of touched) {
          const item: any = itemMap.get(itemId);
          const sum = await tx.batchInventory.aggregate({ where: { storeId: o.storeId, batch: { itemId } }, _sum: { quantity: true } });
          const qty = Number(sum._sum.quantity || 0);
          await tx.productInventory.upsert({
            where: { itemId_storeId_unitId: { itemId, storeId: o.storeId, unitId: item.unitId } },
            create: { itemId, storeId: o.storeId, unitId: item.unitId, qty },
            update: { qty },
          });
        }
        const complete = o.items.every((x: any) => x.receivedQty >= x.quantity - 1e-6);
        await tx.purchaseOrder.update({ where: { id: o.id }, data: { status: complete ? 'RECEIVED' : 'PARTIAL' } });
        return p;
      },
      { timeout: 60_000 },
    );
    const units = lines.reduce((a, l) => a + Number(l.quantity), 0);
    return { ...(await this.get(id)), message: `Received ${lines.length} line(s), ${units} unit(s) into stock`, purchaseId: purchase.id };
  }
}
