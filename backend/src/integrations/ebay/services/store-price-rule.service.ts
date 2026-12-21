import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type {
  StorePriceRounding,
  StorePriceRule,
} from '../../../listings/utils/store-price.js';

type Row = {
  percent: string;
  amount: string;
  rounding: StorePriceRounding;
  minimum: string | null;
};

/** One price rule per eBay store (store_price_rules). Auto parts only. */
@Injectable()
export class StorePriceRuleService {
  constructor(private readonly db: DataSource) {}

  async get(storeId: string): Promise<StorePriceRule | null> {
    const [row] = await this.db.query<Row[]>(
      `SELECT percent, amount, rounding, minimum FROM store_price_rules WHERE store_id = $1`,
      [storeId],
    );
    return row
      ? {
          percent: Number(row.percent),
          amount: Number(row.amount),
          rounding: row.rounding,
          minimum: row.minimum == null ? null : Number(row.minimum),
        }
      : null;
  }

  async set(storeId: string, rule: StorePriceRule, userId: string) {
    await this.db.query(
      `INSERT INTO store_price_rules (store_id, percent, amount, rounding, minimum, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (store_id) DO UPDATE
         SET percent = EXCLUDED.percent, amount = EXCLUDED.amount, rounding = EXCLUDED.rounding,
             minimum = EXCLUDED.minimum, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [storeId, rule.percent, rule.amount, rule.rounding, rule.minimum, userId],
    );
  }

  async clear(storeId: string) {
    await this.db.query(`DELETE FROM store_price_rules WHERE store_id = $1`, [
      storeId,
    ]);
  }
}
