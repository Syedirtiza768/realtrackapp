import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type Redis from 'ioredis';
import { DataSource } from 'typeorm';
import type { EbayAspect } from '../channels/ebay/ebay-api.types.js';
import { EbayTaxonomyApiService } from '../channels/ebay/ebay-taxonomy-api.service.js';
import { APP_REDIS } from '../common/redis/app-redis.constants.js';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';

export type WantedSpecifics = { required: string[]; recommended: string[] };

const RECOMMENDED = 12;
const DAY = 24 * 60 * 60;
/** Categories change rarely. Spread out, so they are not all asked for again on one day. */
const KEEP_DAYS = 30;
const SPREAD_DAYS = 10;
/** The nightly run renews answers that would expire before the next one. */
const RENEW_BELOW = 2 * DAY;
/** An export waits this long for new categories; the rest are fetched behind it. */
const WAIT_MS = 8_000;
/** Failures in a row after which eBay is left alone until somebody asks again. */
const GIVE_UP_AFTER = 5;
const key = (id: string) => `store-lists:specifics:${id}`;

/**
 * The item specifics eBay asks for per Motors category, kept in Redis. eBay
 * answers about two of these calls a second and publishing shares that limit,
 * so they are asked one at a time and an export never waits long for them.
 */
@Injectable()
export class StoreListSpecificsService {
  private readonly logger = new Logger(StoreListSpecificsService.name);
  private readonly queue = new Map<string, Promise<void>>();
  private last: Promise<void> = Promise.resolve();
  private failures = 0;
  /** Shortened in tests. */
  waitMs = WAIT_MS;

  constructor(
    private readonly db: DataSource,
    private readonly taxonomy: EbayTaxonomyApiService,
    private readonly leader: SchedulerLeaderService,
    @Inject(APP_REDIS) private readonly redis: Redis,
  ) {}

  /** What is known now, and how many categories are still being asked for. */
  async wanted(
    categoryIds: string[],
  ): Promise<{ known: Map<string, WantedSpecifics>; waiting: number }> {
    const ids = [...new Set(categoryIds)].filter((id) => /^\d{1,10}$/.test(id));
    const known = await this.read(ids);
    const missing = ids.filter((id) => !known.has(id));
    if (!missing.length) return { known, waiting: 0 };
    this.failures = 0;
    const asked = missing.map((id) => this.ask(id));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(asked),
      new Promise((done) => {
        timer = setTimeout(done, this.waitMs);
      }),
    ]);
    clearTimeout(timer);
    for (const [id, value] of await this.read(missing)) known.set(id, value);
    return {
      known,
      waiting: missing.filter((id) => this.queue.has(id)).length,
    };
  }

  /** Every category in a store list, before anybody needs it. */
  @Cron('50 4 * * *', { name: 'store-lists-specifics' })
  async scheduled(): Promise<void> {
    await this.leader.runIfLeader('store-lists-specifics', 60 * 60, () =>
      this.fetchAll(),
    );
  }

  async fetchAll(): Promise<void> {
    const rows = await this.db.query<Array<{ id: string }>>(
      `SELECT DISTINCT p.category_id AS id
         FROM store_list_items i JOIN catalog_products p ON p.id = i.catalog_product_id
        WHERE p.category_id ~ '^[0-9]{1,10}$'`,
    );
    this.failures = 0;
    const due: string[] = [];
    for (const { id } of rows)
      if ((await this.redis.ttl(key(id))) < RENEW_BELOW) due.push(id);
    await Promise.all(due.map((id) => this.ask(id)));
    this.logger.log(
      `Item specifics: ${due.length} of ${rows.length} categories asked for`,
    );
  }

  private async read(ids: string[]): Promise<Map<string, WantedSpecifics>> {
    const out = new Map<string, WantedSpecifics>();
    if (!ids.length) return out;
    try {
      const values = await this.redis.mget(ids.map(key));
      values.forEach((v, i) => {
        if (v) out.set(ids[i], JSON.parse(v) as WantedSpecifics);
      });
    } catch (err) {
      this.logger.warn(`Item specifics not read: ${(err as Error).message}`);
    }
    return out;
  }

  /** Joins the line; resolves when the category was answered or given up. */
  private ask(id: string): Promise<void> {
    const waiting = this.queue.get(id);
    if (waiting) return waiting;
    const done = this.last
      .then(() => this.fetch(id))
      .finally(() => this.queue.delete(id));
    this.queue.set(id, done);
    this.last = done;
    return done;
  }

  /**
   * eBay answers 400 for a number that is not a Motors category (some parts
   * carry one). That is an answer, not a failure: nothing is asked for there.
   */
  private async aspects(id: string): Promise<EbayAspect[]> {
    try {
      return await this.taxonomy.getItemAspectsForCategory(
        id,
        EbayTaxonomyApiService.EBAY_MOTORS_TREE_ID,
      );
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response
        ?.status;
      if (status === 400 || status === 404) return [];
      throw err;
    }
  }

  private async fetch(id: string): Promise<void> {
    if (this.failures >= GIVE_UP_AFTER) return;
    try {
      const aspects = await this.aspects(id);
      const names = (required: boolean) =>
        aspects
          .filter(({ aspectConstraint: c }) =>
            required
              ? c?.aspectRequired === true
              : c?.aspectRequired !== true && c?.aspectUsage === 'RECOMMENDED',
          )
          .map((a) => a.localizedAspectName);
      const value: WantedSpecifics = {
        required: names(true),
        recommended: names(false).slice(0, RECOMMENDED),
      };
      const days = KEEP_DAYS + Math.random() * SPREAD_DAYS;
      await this.redis.set(
        key(id),
        JSON.stringify(value),
        'EX',
        Math.round(days * DAY),
      );
      this.failures = 0;
    } catch (err) {
      this.failures += 1;
      this.logger.warn(
        `No item specifics for category ${id}: ${(err as Error).message}`,
      );
    }
  }
}
