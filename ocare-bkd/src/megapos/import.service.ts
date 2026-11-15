import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { parsePackSpec } from './packs';

/* eslint-disable @typescript-eslint/no-explicit-any */

export type ImportKind = 'stock' | 'customers' | 'suppliers';

export interface RowError {
  row: number;
  message: string;
}

export interface ParsedSheet<T> {
  rows: Array<T & { _row: number }>;
  errors: RowError[];
}

/** Names used on the template's grey example rows (skipped if left in). */
const EXAMPLE_NAMES = new Set(['Paracetamol 500mg Tablets', 'Amoxicillin 500mg Capsules']);

// ───────────── Column definitions (also used to build the template) ─────────────
export type Col = { key: string; header: string; required?: boolean; note: string; example: string | number; width?: number };

export const STOCK_COLUMNS: Col[] = [
  { key: 'name', header: 'Item name*', required: true, note: 'Name as it should appear on the till and receipt', example: 'Paracetamol 500mg Tablets', width: 32 },
  { key: 'genericName', header: 'Generic name', note: 'Active ingredient(s), separate with ; — used for safety checks', example: 'paracetamol', width: 22 },
  { key: 'category', header: 'Category*', required: true, note: 'Created if it does not exist', example: 'Pain relief', width: 18 },
  { key: 'unit', header: 'Unit*', required: true, note: 'How you count it: Tablet, Strip, Box, Bottle…', example: 'Box', width: 12 },
  { key: 'packs', header: 'Smaller packs', note: 'Also sold opened? Strip=10; Tablet=100 means one Box holds 10 strips or 100 tablets. Prices are worked out per strip/tablet', example: 'Strip=10; Tablet=100', width: 22 },
  { key: 'barcode', header: 'Barcode', note: 'Scanned code on the pack', example: '6001234567890', width: 18 },
  { key: 'sku', header: 'SKU / code', note: 'Your own item code. Leave blank to auto-generate', example: 'PCM500', width: 14 },
  { key: 'requiresPrescription', header: 'Prescription only (Yes/No)', note: 'Yes for POM medicines', example: 'No', width: 14 },
  { key: 'controlled', header: 'Controlled (Yes/No)', note: 'Yes for controlled/scheduled medicines', example: 'No', width: 12 },
  { key: 'sellingPrice', header: 'Selling price*', required: true, note: 'Retail price per unit, UGX', example: 3500, width: 14 },
  { key: 'wholesalePrice', header: 'Wholesale price', note: 'Blank = same as selling price', example: 3000, width: 14 },
  { key: 'buyingPrice', header: 'Buying price*', required: true, note: 'Cost per unit, UGX', example: 2200, width: 14 },
  { key: 'batchNumber', header: 'Batch number*', required: true, note: 'From the pack', example: 'B2401', width: 14 },
  { key: 'expiryDate', header: 'Expiry date*', required: true, note: 'YYYY-MM-DD (or MM/YYYY)', example: '2027-06-30', width: 14 },
  { key: 'quantity', header: 'Quantity*', required: true, note: 'Units in stock now, in this store', example: 120, width: 11 },
  { key: 'store', header: 'Store', note: 'Store name in MegaPOS. Blank = the store picked on the import screen', example: 'Main Store', width: 16 },
  { key: 'brand', header: 'Brand / manufacturer', note: 'Blank = Generic', example: 'Generic', width: 18 },
  { key: 'alertLevel', header: 'Alert stock level', note: 'Warn when stock falls to this', example: 20, width: 12 },
  { key: 'description', header: 'Description', note: 'Optional notes, dosage', example: 'For pain and fever', width: 28 },
];

export const CUSTOMER_COLUMNS: Col[] = [
  { key: 'fullName', header: 'Full name*', required: true, note: 'Customer name', example: 'Sarah Namubiru', width: 26 },
  { key: 'phone', header: 'Phone', note: '07XX XXX XXX', example: '0772123456', width: 16 },
  { key: 'email', header: 'Email', note: 'Optional', example: 'sarah@example.com', width: 24 },
  { key: 'address', header: 'Address', note: 'Optional', example: 'Ntinda, Kampala', width: 24 },
  { key: 'gender', header: 'Gender (Male/Female)', note: 'Optional', example: 'Female', width: 14 },
];

export const SUPPLIER_COLUMNS: Col[] = [
  { key: 'businessName', header: 'Business name*', required: true, note: 'Supplier company', example: 'Kampala Pharma Distributors Ltd', width: 30 },
  { key: 'contactPerson', header: 'Contact person', note: 'Optional', example: 'John Mukasa', width: 20 },
  { key: 'phone', header: 'Phone*', required: true, note: 'Must be different for each supplier', example: '0414000000', width: 16 },
  { key: 'email', header: 'Email', note: 'Optional', example: 'orders@kpd.co.ug', width: 24 },
  { key: 'address', header: 'Address', note: 'Optional', example: 'Plot 4, Nasser Road', width: 24 },
  { key: 'type', header: 'Type (Company/Individual)', note: 'Blank = Company', example: 'Company', width: 16 },
];

const SHEETS: Record<ImportKind, { sheet: string; cols: Col[] }> = {
  stock: { sheet: 'Stock', cols: STOCK_COLUMNS },
  customers: { sheet: 'Customers', cols: CUSTOMER_COLUMNS },
  suppliers: { sheet: 'Suppliers', cols: SUPPLIER_COLUMNS },
};

const norm = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/\*/g, '')
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const cellText = (v: any): string => {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellText(v.result);
    if ('text' in v) return String(v.text);
    if ('richText' in v) return (v.richText as any[]).map((r) => r.text).join('');
    if ('hyperlink' in v) return String(v.text ?? v.hyperlink);
  }
  return String(v).trim();
};

const num = (v: any): number | null => {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v;
  const n = Number(cellText(v).replace(/[, ]|ugx|shs?\.?/gi, ''));
  return Number.isFinite(n) ? n : null;
};

const yes = (v: any) => /^(y|yes|true|1|rx|pom)$/i.test(cellText(v));

/** Accepts real dates, YYYY-MM-DD, DD/MM/YYYY and MM/YYYY (→ last day of that month). */
const parseDate = (v: any): Date | null => {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v;
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400 * 1000)); // Excel serial
  const s = cellText(v);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  m = /^(\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return new Date(Date.UTC(+m[2], +m[1], 0));
  m = /^(\d{4})[/.-](\d{1,2})$/.exec(s);
  if (m) return new Date(Date.UTC(+m[1], +m[2], 0));
  return null;
};

const ugPhone = (v: any) => {
  const d = cellText(v).replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('256') && d.length === 12) return `0${d.slice(3)}`;
  if (d.length === 9) return `0${d}`;
  return d;
};

@Injectable()
export class ImportService {
  private readonly logger = new Logger(ImportService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ───────────── Template ─────────────

  async template(): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'MegaPOS';
    const blue = 'FF0F3A89';

    const readme = wb.addWorksheet('Read me', { properties: { tabColor: { argb: blue } } });
    readme.columns = [{ width: 4 }, { width: 110 }];
    const lines: Array<[string, boolean?]> = [
      ['MegaPOS import template', true],
      [''],
      ['How to use this file', true],
      ['1. Fill the Stock sheet (and Customers / Suppliers if you have them). One row per batch of stock.'],
      ['2. Columns with * are required. Keep the header row exactly as it is; do not rename or reorder columns.'],
      ['3. Same item, several batches? Repeat the item on several rows with different batch numbers and expiry dates.'],
      ['4. Dates: 2027-06-30 is best. 30/06/2027 and 06/2027 (end of that month) also work.'],
      ['4b. Sell opened packs too? Keep the Unit as the full pack (Box) and fill "Smaller packs", e.g. Strip=10; Tablet=100. Stock stays in boxes; the till sells strips and tablets from it.'],
      ['5. Prices are in UGX with no commas or currency signs needed (3500, not "UGX 3,500").'],
      ['6. Delete the example rows (in grey) before importing.'],
      ['7. In MegaPOS: Inventory → Import from Excel → choose this file → Check file. Fix any rows it lists, then Import.'],
      [''],
      ['Coming from another system?', true],
      ['Export your stock list to Excel, then copy each column into the matching column here (Paste Special → Values).'],
      ['Most systems call these columns: Product/Description → Item name · Cost → Buying price · Price/Retail → Selling price · Qty/Balance → Quantity · Expiry/Exp → Expiry date · Batch/Lot → Batch number.'],
      [''],
      ['What happens on import', true],
      ['• Categories, units, brands and items that do not exist yet are created.'],
      ['• Items are matched by SKU, then barcode, then exact name, so re-importing updates prices instead of duplicating items.'],
      ['• Quantity sets the stock of that batch in that store to the number in the sheet (opening balance). Choose "Add" on the import screen to add instead.'],
      ['• Expired batches are imported (so you can see and write them off) but never sold.'],
      ['• Customers with the same phone number are updated, not duplicated. Suppliers are matched by phone.'],
    ];
    lines.forEach(([t, bold], i) => {
      const cell = readme.getCell(i + 1, 2);
      cell.value = t;
      cell.font = { bold: !!bold, size: bold ? (i === 0 ? 16 : 12) : 11, color: { argb: bold ? blue : 'FF1F2937' } };
      cell.alignment = { wrapText: true, vertical: 'top' };
    });

    for (const kind of ['stock', 'customers', 'suppliers'] as ImportKind[]) {
      const { sheet, cols } = SHEETS[kind];
      const ws = wb.addWorksheet(sheet, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width || 16 }));
      const header = ws.getRow(1);
      header.height = 30;
      header.eachCell((cell, i) => {
        const col = cols[i - 1];
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: col.required ? blue : 'FF2F52A2' } };
        cell.alignment = { vertical: 'middle', wrapText: true };
        cell.note = col.note;
      });
      const example = ws.addRow(Object.fromEntries(cols.map((c) => [c.key, c.example])));
      example.eachCell((cell) => {
        cell.font = { italic: true, color: { argb: 'FF6B7280' } };
      });
      if (kind === 'stock') {
        ws.addRow({
          name: 'Amoxicillin 500mg Capsules', genericName: 'amoxicillin', category: 'Antibiotics', unit: 'Box', packs: 'Strip=10', barcode: '', sku: '',
          requiresPrescription: 'Yes', controlled: 'No', sellingPrice: 9500, wholesalePrice: 8500, buyingPrice: 6000,
          batchNumber: 'AMX-0425', expiryDate: '2027-12-31', quantity: 40, store: 'Main Store', brand: 'Generic', alertLevel: 10, description: '',
        }).eachCell((cell) => (cell.font = { italic: true, color: { argb: 'FF6B7280' } }));
        // Yes/No dropdowns
        for (const key of ['requiresPrescription', 'controlled']) {
          const colIdx = cols.findIndex((c) => c.key === key) + 1;
          for (let r = 2; r <= 5000; r++) {
            ws.getCell(r, colIdx).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Yes,No"'] };
          }
        }
      }
    }
    const out = await wb.xlsx.writeBuffer();
    return Buffer.from(out as ArrayBuffer);
  }

  // ───────────── Reading a file ─────────────

  private async readSheet(buffer: Buffer, kind: ImportKind): Promise<ParsedSheet<Record<string, any>>> {
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buffer as any);
    } catch {
      throw new BadRequestException('This is not an Excel (.xlsx) file. In Excel use File → Save As → Excel Workbook (.xlsx).');
    }
    const { sheet, cols } = SHEETS[kind];
    // The named sheet, else the first sheet that has our required headers
    const candidates = [wb.getWorksheet(sheet), ...wb.worksheets].filter(Boolean) as ExcelJS.Worksheet[];
    let ws: ExcelJS.Worksheet | undefined;
    let colIndex: Record<string, number> = {};
    for (const w of candidates) {
      const map: Record<string, number> = {};
      w.getRow(1).eachCell((cell, i) => {
        const h = norm(cellText(cell.value));
        const col = cols.find((c) => norm(c.header) === h || norm(c.key) === h);
        if (col && !(col.key in map)) map[col.key] = i;
      });
      if (cols.filter((c) => c.required).every((c) => c.key in map)) {
        ws = w;
        colIndex = map;
        break;
      }
    }
    if (!ws) {
      const missing = cols.filter((c) => c.required).map((c) => c.header.replace('*', ''));
      throw new BadRequestException(`Couldn't find the ${sheet} columns. The first row must have: ${missing.join(', ')}. Use the MegaPOS template.`);
    }

    const rows: Array<Record<string, any> & { _row: number }> = [];
    const errors: RowError[] = [];
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) return;
      const rec: Record<string, any> = { _row: rowNumber };
      let any = false;
      for (const c of cols) {
        const idx = colIndex[c.key];
        const v = idx ? row.getCell(idx).value : null;
        rec[c.key] = v;
        if (cellText(v) !== '') any = true;
      }
      if (!any) return;
      // Skip the template's grey example rows if they were left in
      const firstCell = row.getCell(colIndex[cols[0].key]);
      const firstText = cellText(rec[cols[0].key]);
      if ((firstCell.font as any)?.italic && (firstText === String(cols[0].example) || EXAMPLE_NAMES.has(firstText))) return;
      for (const c of cols) {
        if (c.required && cellText(rec[c.key]) === '') errors.push({ row: rowNumber, message: `${c.header.replace('*', '')} is empty` });
      }
      rows.push(rec as any);
    });
    if (rows.length > 20000) throw new BadRequestException('Too many rows (over 20,000). Split the file and import in parts.');
    return { rows, errors };
  }

  // ───────────── Validation ─────────────

  private async validateStock(rows: any[], defaultStoreId?: string) {
    const errors: RowError[] = [];
    const stores = await this.prisma.store.findMany({ select: { id: true, name: true } });
    const storeByName = new Map(stores.map((s: any) => [s.name.trim().toLowerCase(), s.id]));
    const valid: any[] = [];
    for (const r of rows) {
      const e = (message: string) => errors.push({ row: r._row, message });
      const out: any = {
        row: r._row,
        name: cellText(r.name),
        genericName: cellText(r.genericName).toLowerCase() || null,
        category: cellText(r.category),
        unit: cellText(r.unit),
        barcode: cellText(r.barcode) || null,
        sku: cellText(r.sku) || null,
        requiresPrescription: yes(r.requiresPrescription),
        controlled: yes(r.controlled),
        sellingPrice: num(r.sellingPrice),
        wholesalePrice: num(r.wholesalePrice),
        buyingPrice: num(r.buyingPrice),
        batchNumber: cellText(r.batchNumber),
        expiryDate: parseDate(r.expiryDate),
        quantity: num(r.quantity),
        brand: cellText(r.brand) || 'Generic',
        alertLevel: num(r.alertLevel) ?? 0,
        description: cellText(r.description),
        packs: [] as Array<{ name: string; factor: number }>,
      };
      const storeName = cellText(r.store).toLowerCase();
      out.storeId = storeName ? storeByName.get(storeName) : defaultStoreId;
      let ok = true;
      if (!out.name || !out.category || !out.unit || !out.batchNumber) ok = false; // reported as "empty" already
      if (out.sellingPrice == null || out.sellingPrice < 0) (e('Selling price must be a number'), (ok = false));
      if (out.buyingPrice == null || out.buyingPrice < 0) (e('Buying price must be a number'), (ok = false));
      if (out.wholesalePrice != null && out.wholesalePrice < 0) (e('Wholesale price must be a number'), (ok = false));
      if (out.quantity == null || out.quantity < 0) (e('Quantity must be 0 or more'), (ok = false));
      if (!out.expiryDate) (e(`Expiry date "${cellText(r.expiryDate)}" is not a date (use 2027-06-30)`), (ok = false));
      if (!out.storeId) (e(storeName ? `Store "${cellText(r.store)}" not found in MegaPOS` : 'Choose a store on the import screen or fill the Store column'), (ok = false));
      if (out.name.length > 190) (e('Item name is too long'), (ok = false));
      try {
        out.packs = parsePackSpec(cellText(r.packs));
        if (out.packs.some((p: any) => p.name.toLowerCase() === out.unit.toLowerCase())) (e(`Smaller packs: "${out.unit}" is already the unit`), (ok = false));
      } catch (err) {
        e(`Smaller packs: ${(err as Error).message}`);
        ok = false;
      }
      if (ok) valid.push(out);
    }
    // Same batch twice in the same store
    const seen = new Map<string, number>();
    for (const v of valid) {
      const k = `${(v.sku || v.barcode || v.name).toLowerCase()}|${v.batchNumber.toLowerCase()}|${v.storeId}`;
      if (seen.has(k)) errors.push({ row: v.row, message: `Same item and batch as row ${seen.get(k)} — combine them into one row` });
      else seen.set(k, v.row);
    }
    const dupRows = new Set(errors.map((x) => x.row));
    return { valid: valid.filter((v) => !dupRows.has(v.row)), errors };
  }

  private validateCustomers(rows: any[]) {
    const errors: RowError[] = [];
    const valid: any[] = [];
    for (const r of rows) {
      const fullName = cellText(r.fullName).replace(/\s+/g, ' ');
      if (!fullName) continue;
      const phone = ugPhone(r.phone);
      if (phone && !/^0\d{9}$/.test(phone)) {
        errors.push({ row: r._row, message: `Phone "${cellText(r.phone)}" doesn't look like a Ugandan number (07XX XXX XXX)` });
        continue;
      }
      const email = cellText(r.email).toLowerCase();
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        errors.push({ row: r._row, message: `Email "${email}" is not valid` });
        continue;
      }
      const g = cellText(r.gender).toLowerCase();
      valid.push({ row: r._row, fullName, phone: phone || null, email: email || null, address: cellText(r.address) || null, gender: g.startsWith('m') ? 'Male' : g.startsWith('f') ? 'Female' : null });
    }
    return { valid, errors };
  }

  private validateSuppliers(rows: any[]) {
    const errors: RowError[] = [];
    const valid: any[] = [];
    const phones = new Set<string>();
    for (const r of rows) {
      const businessName = cellText(r.businessName);
      const phone = ugPhone(r.phone) || cellText(r.phone);
      if (!businessName || !phone) continue;
      if (phones.has(phone)) {
        errors.push({ row: r._row, message: `Phone ${phone} is used by another supplier in this file` });
        continue;
      }
      phones.add(phone);
      const email = cellText(r.email).toLowerCase();
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        errors.push({ row: r._row, message: `Email "${email}" is not valid` });
        continue;
      }
      const contact = cellText(r.contactPerson).split(/\s+/);
      valid.push({
        row: r._row,
        businessName,
        phone,
        email: email || null,
        address: cellText(r.address) || null,
        firstName: contact[0] || null,
        lastName: contact.slice(1).join(' ') || null,
        type: /^ind/i.test(cellText(r.type)) ? 'INDIVIDUAL' : 'BUSINESS',
      });
    }
    return { valid, errors };
  }

  // ───────────── Preview & import ─────────────

  async preview(kind: ImportKind, buffer: Buffer, opts: { storeId?: string }) {
    const { rows, errors: emptyErrors } = await this.readSheet(buffer, kind);
    const checked =
      kind === 'stock' ? await this.validateStock(rows, opts.storeId) : kind === 'customers' ? this.validateCustomers(rows) : this.validateSuppliers(rows);
    const errors = [...emptyErrors, ...checked.errors].sort((a, b) => a.row - b.row);
    const summary: Record<string, number> = { rows: rows.length, ready: checked.valid.length, problems: new Set(errors.map((e) => e.row)).size };
    if (kind === 'stock') {
      const names = [...new Set(checked.valid.map((v: any) => v.name.toLowerCase()))];
      const existing = await this.prisma.item.count({ where: { name: { in: names } } });
      summary.items = names.length;
      summary.newItems = Math.max(0, names.length - existing);
      summary.totalUnits = checked.valid.reduce((a: number, v: any) => a + v.quantity, 0);
      summary.stockValue = Math.round(checked.valid.reduce((a: number, v: any) => a + v.quantity * v.buyingPrice, 0));
      summary.expired = checked.valid.filter((v: any) => v.expiryDate.getTime() < Date.now()).length;
    }
    return {
      status: 200,
      message: errors.length ? `${summary.problems} row(s) need fixing` : 'File looks good',
      data: { kind, summary, errors: errors.slice(0, 500), sample: checked.valid.slice(0, 8) },
    };
  }

  async commit(kind: ImportKind, buffer: Buffer, opts: { storeId?: string; mode?: 'set' | 'add'; employeeId: string }) {
    const { rows } = await this.readSheet(buffer, kind);
    if (kind === 'stock') {
      const { valid, errors } = await this.validateStock(rows, opts.storeId);
      const res = await this.importStock(valid, opts.mode === 'add' ? 'add' : 'set', opts.employeeId);
      return { status: 200, message: `Imported ${res.batches} batch row(s) for ${res.items} item(s)`, data: { ...res, skipped: errors.length, errors: [...errors, ...res.errors].slice(0, 500) } };
    }
    if (kind === 'customers') {
      const { valid, errors } = this.validateCustomers(rows);
      const res = await this.importCustomers(valid);
      return { status: 200, message: `Imported ${res.created} new and updated ${res.updated} customer(s)`, data: { ...res, skipped: errors.length, errors } };
    }
    const { valid, errors } = this.validateSuppliers(rows);
    const res = await this.importSuppliers(valid);
    return { status: 200, message: `Imported ${res.created} new and updated ${res.updated} supplier(s)`, data: { ...res, skipped: errors.length, errors } };
  }

  private async importStock(rows: any[], mode: 'set' | 'add', employeeId: string) {
    const cache = { category: new Map<string, string>(), unit: new Map<string, string>(), brand: new Map<string, string>() };
    const getId = async (kind: 'category' | 'unit' | 'brand', name: string) => {
      const key = name.trim().toLowerCase();
      const hit = cache[kind].get(key);
      if (hit) return hit;
      let id: string;
      if (kind === 'category') {
        const found = await this.prisma.itemCategory.findFirst({ where: { name: name.trim() } });
        id = found?.id || (await this.prisma.itemCategory.create({ data: { name: name.trim() } })).id;
      } else if (kind === 'unit') {
        const found = await this.prisma.unit.findFirst({ where: { name: name.trim() } });
        id = found?.id || (await this.prisma.unit.create({ data: { name: name.trim(), abr: name.trim().slice(0, 6) } })).id;
      } else {
        const found = await this.prisma.brand.findFirst({ where: { name: name.trim() } });
        id = found?.id || (await this.prisma.brand.create({ data: { name: name.trim() } })).id;
      }
      cache[kind].set(key, id);
      return id;
    };

    const errors: RowError[] = [];
    const touched = new Map<string, { itemId: string; storeId: string; unitId: string }>();
    const itemIds = new Set<string>();
    let batches = 0;

    for (const r of rows) {
      try {
        const categoryId = await getId('category', r.category);
        const unitId = await getId('unit', r.unit);
        const brandId = await getId('brand', r.brand);

        // Match: SKU → barcode → exact name
        let item: any = null;
        if (r.sku) item = await this.prisma.item.findUnique({ where: { sku: r.sku } });
        if (!item && r.barcode) item = await this.prisma.item.findFirst({ where: { barcode: r.barcode } });
        if (!item) item = await this.prisma.item.findFirst({ where: { name: r.name } });

        const itemData: any = {
          name: r.name,
          categoryId,
          unitId,
          sellingPrice: r.sellingPrice,
          requiresPrescription: r.requiresPrescription,
          controlled: r.controlled,
          ...(r.genericName ? { genericName: r.genericName } : {}),
          ...(r.barcode ? { barcode: r.barcode } : {}),
          ...(r.description ? { description: r.description } : {}),
          ...(r.alertLevel ? { alertStockLevel: r.alertLevel } : {}),
        };
        if (item) {
          item = await this.prisma.item.update({ where: { id: item.id }, data: itemData });
        } else {
          item = await this.prisma.item.create({
            data: {
              ...itemData,
              sku: r.sku || `IMP-${randomUUID().slice(0, 8).toUpperCase()}`,
              description: r.description || '',
              alertStockLevel: r.alertLevel || 0,
              image: '',
              showInPos: false,
            },
          });
        }
        itemIds.add(item.id);

        for (const p of r.packs || []) {
          await this.prisma.itemPack.upsert({
            where: { itemId_name: { itemId: item.id, name: p.name } },
            create: { itemId: item.id, name: p.name, factor: p.factor },
            update: { factor: p.factor },
          });
        }

        const batch = await this.prisma.batch.upsert({
          where: { itemId_number: { itemId: item.id, number: r.batchNumber } },
          create: {
            itemId: item.id,
            number: r.batchNumber,
            expiryDate: r.expiryDate,
            brandId,
            buyingPrice: r.buyingPrice,
            sellingPrice: r.sellingPrice,
            wholesalePrice: r.wholesalePrice ?? r.sellingPrice,
            ...(r.barcode ? { barcode: r.barcode } : {}),
          },
          update: {
            expiryDate: r.expiryDate,
            brandId,
            buyingPrice: r.buyingPrice,
            sellingPrice: r.sellingPrice,
            wholesalePrice: r.wholesalePrice ?? r.sellingPrice,
          },
        });

        await this.prisma.batchInventory.upsert({
          where: { batchId_storeId: { batchId: batch.id, storeId: r.storeId } },
          create: { batchId: batch.id, storeId: r.storeId, quantity: r.quantity },
          update: mode === 'add' ? { quantity: { increment: r.quantity } } : { quantity: r.quantity },
        });

        await this.prisma.inventoryRecord.create({
          data: {
            category: 'Restock',
            itemId: item.id,
            storeId: r.storeId,
            batchId: batch.id,
            qty: r.quantity,
            unitId: item.unitId,
            source: 'Excel import',
            description: `${mode === 'add' ? 'Added' : 'Opening balance'} from import (batch ${r.batchNumber})`,
            recordedBy: employeeId,
          },
        });

        touched.set(`${item.id}|${r.storeId}`, { itemId: item.id, storeId: r.storeId, unitId: item.unitId });
        batches++;
      } catch (err) {
        this.logger.warn(`Import row ${r.row} failed: ${(err as Error).message}`);
        errors.push({ row: r.row, message: `Couldn't save: ${(err as Error).message.split('\n').pop()?.slice(0, 160)}` });
      }
    }

    // Store totals = sum of batch quantities
    for (const t of touched.values()) {
      const sum = await this.prisma.batchInventory.aggregate({
        where: { storeId: t.storeId, batch: { itemId: t.itemId } },
        _sum: { quantity: true },
      });
      const qty = Number(sum._sum.quantity || 0);
      await this.prisma.productInventory.upsert({
        where: { itemId_storeId_unitId: { itemId: t.itemId, storeId: t.storeId, unitId: t.unitId } },
        create: { itemId: t.itemId, storeId: t.storeId, unitId: t.unitId, qty },
        update: { qty },
      });
    }
    return { batches, items: itemIds.size, errors };
  }

  private async importCustomers(rows: any[]) {
    let created = 0;
    let updated = 0;
    for (const r of rows) {
      const [firstName, ...rest] = r.fullName.split(' ');
      const data: any = { firstName, lastName: rest.join(' ') || '-', fullName: r.fullName, address: r.address, ...(r.gender ? { gender: r.gender } : {}) };
      const existing = r.phone ? await this.prisma.client.findFirst({ where: { phone: r.phone, deletedAt: null } }) : null;
      if (existing) {
        await this.prisma.client.update({ where: { id: existing.id }, data });
        updated++;
      } else {
        const emailTaken = r.email ? await this.prisma.client.findUnique({ where: { email: r.email } }) : null;
        await this.prisma.client.create({
          data: {
            ...data,
            phone: r.phone,
            provider: 'In_Shop',
            email: r.email && !emailTaken ? r.email : `client-${randomUUID()}@noemail.megapos`,
            password: 'xx',
          },
        });
        created++;
      }
    }
    return { created, updated };
  }

  private async importSuppliers(rows: any[]) {
    let created = 0;
    let updated = 0;
    for (const r of rows) {
      const data: any = { businessName: r.businessName, firstName: r.firstName, lastName: r.lastName, address: r.address, type: r.type };
      const existing = await this.prisma.supplier.findUnique({ where: { contact: r.phone } });
      if (existing) {
        await this.prisma.supplier.update({ where: { id: existing.id }, data });
        updated++;
      } else {
        const emailTaken = r.email ? await this.prisma.supplier.findUnique({ where: { email: r.email } }) : null;
        await this.prisma.supplier.create({
          data: { ...data, contact: r.phone, email: r.email && !emailTaken ? r.email : `supplier-${randomUUID().slice(0, 12)}@noemail.megapos` },
        });
        created++;
      }
    }
    return { created, updated };
  }
}
