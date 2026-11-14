/** Uganda is UTC+3 all year (no daylight saving). */
export const KAMPALA_OFFSET = '+03:00';

/** Today's date in Kampala as YYYY-MM-DD. */
export const kampalaToday = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

/** Start and end (exclusive) of a Kampala calendar day, as UTC instants. */
export function kampalaDay(date?: string) {
  const d = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : kampalaToday();
  const start = new Date(`${d}T00:00:00${KAMPALA_OFFSET}`);
  const end = new Date(start.getTime() + 24 * 3600_000);
  return { date: d, start, end };
}
