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

/** Both days included: from local midnight to the midnight after `to`. */
export function rangeInstants({ from, to }: SyncDateRange): { from: string; to: string } {
  const end = new Date(`${to}T00:00:00`);
  end.setDate(end.getDate() + 1);
  return { from: new Date(`${from}T00:00:00`).toISOString(), to: end.toISOString() };
}
