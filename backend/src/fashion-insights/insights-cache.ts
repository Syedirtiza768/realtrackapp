/**
 * Keeps computed results in memory so a page does not wait for a heavy read.
 * Younger than `freshMs`: returned as is. Up to `staleMs`: returned at once while
 * a new result is computed in the background. Older: computed before returning.
 * Simultaneous requests for one key share a single computation.
 */
export class InsightsCache<T> {
  private values = new Map<string, { at: number; value: T }>();
  private pending = new Map<string, Promise<T>>();

  constructor(
    private readonly freshMs: number,
    private readonly staleMs: number,
    private readonly maxEntries = 50,
    private readonly now: () => number = Date.now,
  ) {}

  async get(key: string, compute: () => Promise<T>): Promise<T> {
    const hit = this.values.get(key);
    const age = hit ? this.now() - hit.at : Infinity;
    if (hit && age < this.freshMs) return hit.value;
    const next = this.refresh(key, compute);
    if (hit && age < this.staleMs) {
      // A failed background refresh keeps the old value until it is too old.
      next.catch(() => undefined);
      return hit.value;
    }
    return next;
  }

  /** Forget everything, including results still being computed from old data. */
  clear(): void {
    this.values = new Map();
    this.pending = new Map();
  }

  private refresh(key: string, compute: () => Promise<T>): Promise<T> {
    const running = this.pending.get(key);
    if (running) return running;
    const { values, pending } = this;
    const at = this.now();
    const run = compute()
      .then((value) => {
        values.delete(key);
        values.set(key, { at, value });
        if (values.size > this.maxEntries)
          values.delete(values.keys().next().value as string);
        return value;
      })
      .finally(() => pending.delete(key));
    pending.set(key, run);
    return run;
  }
}
