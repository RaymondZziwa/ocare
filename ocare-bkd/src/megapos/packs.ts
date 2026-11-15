/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Pack sizes: one item, one stock (counted in the item's base unit), sold as a box, a strip
 * or a single tablet. A pack's `factor` is how much of the base unit it is:
 *   base unit Box of 100 tablets → Strip of 10 = 0.1, Tablet = 0.01, Carton of 10 boxes = 10.
 */

/** Rounds quantities so repeated fractions (0.01 × 100) don't leave dust like 0.9999999. */
export const roundQty = (n: number) => Math.round(n * 1e6) / 1e6;

/** Pack price from the base-unit price, rounded UP to the nearest UGX 50 (min 50). */
export function autoPackPrice(basePrice: number, factor: number) {
  const raw = Number(basePrice) * Number(factor);
  if (!(raw > 0)) return 0;
  if (factor >= 1) return Math.round(raw); // bigger packs: exact multiple
  return Math.max(50, Math.ceil(raw / 50) * 50);
}

export function packPrices(pack: { factor: number; sellingPrice?: any; wholesalePrice?: any }, batch: { sellingPrice: any; wholesalePrice: any }) {
  const sell = pack.sellingPrice != null && Number(pack.sellingPrice) > 0 ? Number(pack.sellingPrice) : autoPackPrice(Number(batch.sellingPrice), pack.factor);
  const whole =
    pack.wholesalePrice != null && Number(pack.wholesalePrice) > 0
      ? Number(pack.wholesalePrice)
      : autoPackPrice(Number(batch.wholesalePrice || batch.sellingPrice), pack.factor);
  return { sell, whole };
}

/** "Strip=10; Tablet=100" (smaller packs, how many in one base unit) → packs. Also "Carton=x10" for bigger. */
export function parsePackSpec(spec: string): Array<{ name: string; factor: number }> {
  return String(spec || '')
    .split(/[;,]/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const m = p.match(/^(.+?)\s*[=:]\s*(x\s*)?(\d+(?:\.\d+)?)$/i);
      if (!m) throw new Error(`"${p}" — write packs like Strip=10; Tablet=100`);
      const n = Number(m[3]);
      if (!(n > 0)) throw new Error(`"${p}" — the number must be more than 0`);
      return { name: m[1].trim().slice(0, 40), factor: m[2] ? n : 1 / n };
    });
}
