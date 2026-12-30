/** Days as the date inputs give them, `YYYY-MM-DD`, in the viewer's time zone. */
export interface SyncDateRange {
  from: string;
  to: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function dayString(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The last `count` days up to and including today, `offset` days back. */
export function lastDays(count: number, offset = 0, today = new Date()): SyncDateRange {
  const day = (back: number) =>
    dayString(new Date(today.getFullYear(), today.getMonth(), today.getDate() - back));
  return { from: day(offset + count - 1), to: day(offset) };
}

/** A pipeline sheet covers this many sync days at most: reading photos costs money. */
export const SHEET_DAYS = 2;

export function fitsSheet({ from, to }: SyncDateRange): boolean {
  const last = new Date(`${from}T00:00:00`);
  last.setDate(last.getDate() + SHEET_DAYS - 1);
  return to <= dayString(last);
}

/** "30 Dec" or "29 Dec to 30 Dec". */
export function rangeLabel({ from, to }: SyncDateRange): string {
  const label = (day: string) =>
    new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return from === to ? label(from) : `${label(from)} to ${label(to)}`;
}

/** Both days included: from local midnight to the midnight after `to`. */
export function rangeInstants({ from, to }: SyncDateRange): { from: string; to: string } {
  const end = new Date(`${to}T00:00:00`);
  end.setDate(end.getDate() + 1);
  return { from: new Date(`${from}T00:00:00`).toISOString(), to: end.toISOString() };
}
