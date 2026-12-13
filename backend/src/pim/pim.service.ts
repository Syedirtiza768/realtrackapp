import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  runPimAnalysis,
  type PimQuery,
  type PimRow,
  type PimSummary,
} from './pim-analysis.js';
import { normalizePartNumber } from './pim-normalize.js';
import {
  PIM_ENRICHABLE_COLUMNS,
  PIM_RULES,
  PIM_RULES_BY_CODE,
  PIM_SUGGESTION_RULES,
  PIM_SUGGESTION_RULES_BY_KEY,
} from './pim-rules.js';
import type {
  PimAggregateDto,
  PimFilterDto,
  PimSearchDto,
  PimSuggestionDecisionDto,
  PimSuggestionQueryDto,
} from './pim.dto.js';

/** Field name in the API → SQL expression. Also the whitelist for `fields`. */
const FIELDS: Record<string, string> = {
  id: 'p.id::text',
  sku: 'p.sku',
  title: 'p.title',
  brand: 'p.brand',
  mpn: 'p.mpn',
  primaryPartNumber: 'p.primary_part_number',
  carMake: 'p.car_make',
  price: 'p.price::float8',
  currency: 'p.currency',
  quantity: 'p.quantity',
  source: 'p.source',
  make: 'p.make',
  yearFrom: 'p.year_from',
  yearTo: 'p.year_to',
  partType: 'p.part_type',
  placement: 'p.placement',
  condition: 'p.item_condition',
  country: 'p.country_of_origin',
  categoryId: 'p.category_id',
  category: 'p.category_leaf',
  categoryPath: 'p.category_name',
  imageCount: 'p.image_count',
  image: 'p.images ->> 0',
  specificsCount: 'p.specifics_count',
  descriptionChars: 'p.description_unique_len',
  locale: 'p.locale',
  qualityScore: 'p.quality_score',
  ebayStatus: 'p.ebay_status',
  issues: 'p.issue_codes',
};

const LIST_FIELDS = [
  'id',
  'sku',
  'title',
  'brand',
  'mpn',
  'price',
  'currency',
  'quantity',
  'source',
  'make',
  'yearFrom',
  'yearTo',
  'partType',
  'condition',
  'categoryId',
  'category',
  'imageCount',
  'image',
  'specificsCount',
  'qualityScore',
  'ebayStatus',
  'issues',
];

const COMPACT_DEFAULT_FIELDS = [
  'sku',
  'title',
  'brand',
  'mpn',
  'price',
  'quantity',
  'qualityScore',
  'ebayStatus',
  'issues',
];

const SORTS: Record<string, string> = {
  quality_asc: 'p.quality_score ASC NULLS LAST, p.id',
  quality_desc: 'p.quality_score DESC NULLS LAST, p.id',
  issues_desc: 'p.blocker_count DESC, p.issue_count DESC, p.id',
  price_asc: 'p.price ASC NULLS LAST, p.id',
  price_desc: 'p.price DESC NULLS LAST, p.id',
  quantity_desc: 'p.quantity DESC, p.id',
  title_asc: 'p.title, p.id',
  sku_asc: 'p.sku',
  updated_desc: 'p.source_updated_at DESC NULLS LAST, p.id',
};

/** Facets, in the order of the GROUPING() bit mask (leftmost = highest bit). */
const FACETS = [
  ['brand', 'p.brand'],
  ['source', 'p.source'],
  ['make', 'p.make'],
  ['partType', 'p.part_type'],
  ['condition', 'p.item_condition'],
  ['ebayStatus', 'p.ebay_status'],
  ['locale', 'p.locale'],
  ['categoryId', 'p.category_id'],
] as const;

interface Dimension {
  key: string;
  label?: string;
  join?: string;
}

const band = (expr: string, steps: Array<[number, string]>, last: string) =>
  `CASE ${steps.map(([limit, name]) => `WHEN ${expr} < ${limit} THEN '${name}'`).join(' ')} ELSE '${last}' END`;

const DIMENSIONS: Record<string, Dimension> = {
  brand: { key: `coalesce(p.brand, '(none)')` },
  source: { key: `coalesce(p.source, '(none)')` },
  make: { key: `coalesce(p.make, '(none)')` },
  partType: { key: `coalesce(p.part_type, '(none)')` },
  condition: { key: `coalesce(p.item_condition, 'unknown')` },
  ebayStatus: { key: `coalesce(p.ebay_status, '(not analysed)')` },
  locale: { key: 'p.locale' },
  category: {
    key: `coalesce(p.category_id, '(none)')`,
    label: 'max(p.category_leaf)',
  },
  categoryRoot: { key: `coalesce(p.category_root, '(no path)')` },
  country: { key: `coalesce(p.country_of_origin, '(none)')` },
  descriptionTemplate: {
    key: `coalesce(p.description_template, '(no template)')`,
  },
  descriptionKind: { key: 'p.description_kind' },
  year: { key: `coalesce(p.year_from::text, '(none)')` },
  qualityBand: {
    key: band(
      'p.quality_score',
      [
        [50, 'D (under 50)'],
        [75, 'C (50-74)'],
        [90, 'B (75-89)'],
      ],
      'A (90-100)',
    ),
  },
  priceBand: {
    key: band(
      'p.price',
      [
        [25, '0-25'],
        [50, '25-50'],
        [100, '50-100'],
        [250, '100-250'],
        [500, '250-500'],
        [1000, '500-1000'],
      ],
      '1000+',
    ),
  },
  photos: {
    key: band(
      'p.image_count',
      [
        [1, '0'],
        [2, '1'],
        [4, '2-3'],
        [8, '4-7'],
        [13, '8-12'],
        [25, '13-24'],
      ],
      '25+',
    ),
  },
  specificsBand: {
    key: band(
      'p.specifics_count',
      [
        [1, '0'],
        [4, '1-3'],
        [7, '4-6'],
        [11, '7-10'],
      ],
      '11+',
    ),
  },
  titleLength: {
    key: band(
      'char_length(p.title)',
      [
        [40, 'under 40'],
        [60, '40-59'],
        [71, '60-70'],
        [81, '71-80'],
      ],
      'over 80',
    ),
  },
  issue: {
    key: 'd.v',
    join: 'CROSS JOIN LATERAL unnest(p.issue_codes) AS d(v)',
  },
  imageHost: {
    key: 'd.v',
    join: 'CROSS JOIN LATERAL unnest(p.image_hosts) AS d(v)',
  },
};

const METRICS: Array<[string, string]> = [
  ['products', 'count(*)::int'],
  ['units', 'coalesce(sum(p.quantity), 0)::float8'],
  ['stockValue', 'round(coalesce(sum(p.price * p.quantity), 0), 2)::float8'],
  ['avgPrice', 'round(avg(p.price), 2)::float8'],
  [
    'medianPrice',
    'round((percentile_cont(0.5) WITHIN GROUP (ORDER BY p.price))::numeric, 2)::float8',
  ],
  ['avgQuality', 'round(avg(p.quality_score), 1)::float8'],
  ['ready', `count(*) FILTER (WHERE p.ebay_status = 'ready')::int`],
  ['optimize', `count(*) FILTER (WHERE p.ebay_status = 'optimize')::int`],
  ['blocked', `count(*) FILTER (WHERE p.ebay_status = 'blocked')::int`],
];

/** What the export does not carry at all; no rule can find these per product. */
const NOT_IN_SOURCE = [
  'Condition: the export has no condition field. It is inferred from the title ("Used", "New") or from the vendor source.',
  'Fitment: there is no vehicle compatibility list. Year and make are read from the title only.',
  'Shipping, return and payment policies, handling time and item location.',
  'Package weight and dimensions.',
  'Cost price, so margin cannot be worked out.',
  'Which eBay store or listing a SKU is live on.',
];

@Injectable()
export class PimService implements OnModuleInit {
  private readonly logger = new Logger(PimService.name);
  private readonly facetCache = new Map<
    string,
    { at: number; value: unknown }
  >();

  constructor(@InjectDataSource() private readonly db: DataSource) {}

  /**
   * A run started by this process cannot survive a restart: its transaction
   * is gone, so the row would say 'running' for ever and block new runs.
   * Runs of the import script are left alone; it is a separate process.
   */
  async onModuleInit(): Promise<void> {
    try {
      await this.rows(
        `UPDATE pim_analysis_runs SET status = 'failed', finished_at = now(),
                error = 'Interrupted by a server restart'
         WHERE status = 'running' AND trigger <> 'import'`,
      );
    } catch (error) {
      // The table does not exist until migration 1793100000000 has run.
      this.logger.warn(
        `PIM startup check skipped: ${(error as Error).message}`,
      );
    }
  }

  /** Rows of a raw query. Values are `unknown` until a caller narrows them. */
  private rows(sql: string, params?: unknown[]): Promise<PimRow[]> {
    return this.db.query<PimRow[]>(sql, params);
  }

  // ── Filters ───────────────────────────────────────────────────────────

  private where(
    f: PimFilterDto,
    fuzzy = false,
  ): { sql: string; params: unknown[]; rank: string | null } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const add = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    let rank: string | null = null;

    const q = f.q?.replace(/\s+/g, ' ').trim();
    if (q && fuzzy) {
      // Typo-tolerant: the query resembles some stretch of SKU, title, brand or
      // number (trigram word similarity, served by the same GIN index).
      const pq = add(q.toLowerCase());
      clauses.push(`${pq} <% p.search_text`);
      rank = `word_similarity(${pq}, p.search_text)`;
    } else if (q) {
      // Three ways to match, each with its own index: words (stemmed full
      // text), a fragment of SKU/title/brand/number (trigram), and a part
      // number in any notation (normalized, exact).
      const pq = add(q);
      const arms = [
        `p.search_tsv @@ websearch_to_tsquery('english', ${pq})`,
        `p.search_tsv @@ plainto_tsquery('simple', ${pq})`,
      ];
      const ranks = [
        // Ranked on the title alone: reading the stored document of every
        // match (descriptions included) made broad searches three times slower.
        `ts_rank(to_tsvector('english', p.title), websearch_to_tsquery('english', ${pq})) * 4`,
        // A title that holds every word beats one that matched through its
        // specifics or description.
        `CASE WHEN to_tsvector('english', p.title) @@ websearch_to_tsquery('english', ${pq}) THEN 2 ELSE 0 END`,
        `CASE WHEN lower(p.sku) = lower(${pq}) THEN 20 ELSE 0 END`,
      ];
      if (q.length >= 3) {
        const lowered = q.toLowerCase();
        arms.push(
          `p.search_text LIKE ${add(`%${lowered.replace(/[\\%_]/g, '\\$&')}%`)}`,
        );
        // No parameter of its own: the count and facet queries share these
        // parameters but not the ranking.
        ranks.push(`similarity(p.search_text, lower(${pq}))`);
      }
      const number = normalizePartNumber(q);
      if (number.length >= 4 && number.length <= 30 && /\d/.test(number)) {
        const pn = add(number);
        arms.push(`p.part_numbers && ARRAY[${pn}]::text[]`);
        ranks.push(
          `CASE WHEN p.primary_part_number = ${pn} THEN 10 WHEN p.part_numbers && ARRAY[${pn}]::text[] THEN 6 ELSE 0 END`,
        );
      }
      clauses.push(`(${arms.join(' OR ')})`);
      rank = ranks.join(' + ');
    }

    const exact = (column: string, value: string | undefined) => {
      if (value === undefined || value === '') return;
      if (value === '(none)') clauses.push(`${column} IS NULL`);
      else clauses.push(`${column} = ${add(value)}`);
    };
    exact('p.brand', f.brand);
    exact('p.category_id', f.categoryId);
    exact('p.source', f.source);
    exact('p.make', f.make);
    exact('p.part_type', f.partType);
    exact('p.locale', f.locale);
    exact('p.ebay_status', f.ebayStatus);
    if (f.condition === 'unknown') clauses.push('p.item_condition IS NULL');
    else exact('p.item_condition', f.condition);
    if (f.issue)
      clauses.push(`p.issue_codes @> ${add(f.issue.split(','))}::text[]`);
    if (f.minScore !== undefined)
      clauses.push(`p.quality_score >= ${add(f.minScore)}`);
    if (f.maxScore !== undefined)
      clauses.push(`p.quality_score <= ${add(f.maxScore)}`);
    if (f.priceMin !== undefined) clauses.push(`p.price >= ${add(f.priceMin)}`);
    if (f.priceMax !== undefined) clauses.push(`p.price <= ${add(f.priceMax)}`);
    if (f.year !== undefined) {
      const y = add(f.year);
      clauses.push(`p.year_from <= ${y} AND p.year_to >= ${y}`);
    }
    if (f.inStock !== undefined)
      clauses.push(f.inStock ? 'p.quantity > 0' : 'p.quantity <= 0');
    if (f.hasImages !== undefined)
      clauses.push(f.hasImages ? 'p.image_count > 0' : 'p.image_count = 0');

    return {
      sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
      params,
      rank,
    };
  }

  // ── Search ────────────────────────────────────────────────────────────

  async search(
    dto: PimSearchDto,
    fuzzy = false,
  ): Promise<Record<string, unknown>> {
    const { sql: where, params, rank } = this.where(dto, fuzzy);
    const pageSize = dto.pageSize ?? 50;
    const page = dto.page ?? 1;

    const names = dto.compact
      ? (dto.fields?.split(',') ?? COMPACT_DEFAULT_FIELDS)
      : LIST_FIELDS;
    const unknown = names.filter((n) => !FIELDS[n]);
    if (unknown.length)
      throw new BadRequestException(
        `Unknown field(s): ${unknown.join(', ')}. Allowed: ${Object.keys(FIELDS).join(', ')}`,
      );
    const select = names.map((n) => `${FIELDS[n]} AS "${n}"`);

    // With exactly one finding selected, show what the rule found per product.
    const singleIssue =
      dto.issue && !dto.issue.includes(',') ? dto.issue : null;
    let join = '';
    const listParams = [...params];
    if (singleIssue && !dto.compact) {
      listParams.push(singleIssue);
      join = `LEFT JOIN pim_product_issues i ON i.product_id = p.id AND i.code = $${listParams.length}`;
      select.push('i.detail AS "issueDetail"');
    }

    const sort =
      dto.sort && dto.sort !== 'relevance'
        ? SORTS[dto.sort]
        : rank
          ? `(${rank}) DESC, p.quality_score DESC NULLS LAST, p.id`
          : 'p.id';
    listParams.push(pageSize, (page - 1) * pageSize);

    const [rows, [{ n }]] = await Promise.all([
      this.rows(
        `SELECT ${select.join(', ')} FROM pim_products p ${join} ${where}
         ORDER BY ${sort} LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      ),
      this.rows(
        `SELECT count(*)::int AS n FROM pim_products p ${where}`,
        params,
      ),
    ]);

    // Nothing matched as typed: try once more allowing for typos.
    if (n === 0 && !fuzzy && dto.q && dto.q.trim().length >= 4) {
      const retry = await this.search(dto, true);
      return { ...retry, fuzzy: true };
    }

    if (dto.compact) {
      return {
        total: n,
        page,
        pageSize,
        columns: names,
        rows: rows.map((r: Record<string, unknown>) =>
          names.map((name) => r[name]),
        ),
      };
    }
    return { total: n, page, pageSize, items: rows };
  }

  async facets(dto: PimFilterDto) {
    const cacheKey = JSON.stringify(dto);
    const cached = this.facetCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 30_000) return cached.value;

    const { sql: where, params } = this.where(dto);
    const columns = FACETS.map(([, column]) => column);
    const [rows, issueRows] = await Promise.all([
      this.rows(
        `SELECT GROUPING(${columns.join(', ')}) AS g, ${columns
          .map((c, i) => `${c} AS f${i}`)
          .join(', ')}, max(p.category_leaf) AS leaf, count(*)::int AS n
         FROM pim_products p ${where}
         GROUP BY GROUPING SETS (${columns.map((c) => `(${c})`).join(', ')})`,
        params,
      ),
      this.rows(
        `SELECT c AS value, count(*)::int AS n
         FROM pim_products p CROSS JOIN LATERAL unnest(p.issue_codes) AS c ${where}
         GROUP BY 1 ORDER BY n DESC`,
        params,
      ),
    ]);

    const out: Record<
      string,
      Array<{ value: string; label?: string; count: number }>
    > = {};
    for (const [name] of FACETS) out[name] = [];
    const bits = FACETS.length;
    for (const row of rows as Array<Record<string, unknown>>) {
      const g = Number(row.g);
      const index = FACETS.findIndex(
        (_, i) => (g & (1 << (bits - 1 - i))) === 0,
      );
      if (index < 0) continue;
      const [name] = FACETS[index];
      const value = row[`f${index}`] as string | null;
      out[name].push({
        value: value ?? '(none)',
        ...(name === 'categoryId' && typeof row.leaf === 'string'
          ? { label: row.leaf }
          : {}),
        count: Number(row.n),
      });
    }
    for (const name of Object.keys(out)) {
      out[name].sort((a, b) => b.count - a.count);
      out[name] = out[name].slice(0, 60);
    }
    out.issue = (issueRows as Array<{ value: string; n: number }>).map((r) => ({
      value: r.value,
      label: PIM_RULES_BY_CODE.get(r.value)?.label,
      count: r.n,
    }));

    if (this.facetCache.size > 200) this.facetCache.clear();
    this.facetCache.set(cacheKey, { at: Date.now(), value: out });
    return out;
  }

  /**
   * Grouped numbers for a question such as "average price and readiness per
   * brand". Returns columns and rows, never products, so an AI can analyse
   * the catalogue in a few hundred tokens.
   */
  async aggregate(dto: PimAggregateDto) {
    const { sql: where, params } = this.where(dto);
    let dimension: Dimension | undefined = DIMENSIONS[dto.groupBy];
    if (!dimension && dto.groupBy.startsWith('specific:')) {
      const name = dto.groupBy.slice('specific:'.length).trim();
      if (!name)
        throw new BadRequestException('specific: needs an item specific name');
      params.push(name);
      dimension = {
        key: 'd.value',
        join: `JOIN pim_product_specifics d ON d.product_id = p.id AND d.name = $${params.length}`,
      };
    }
    if (!dimension) {
      throw new BadRequestException(
        `Unknown groupBy. Allowed: ${Object.keys(DIMENSIONS).join(', ')}, specific:<name>`,
      );
    }
    const limit = dto.limit ?? 50;
    const sortKey = dto.sort ?? 'products';
    const order = dto.order === 'asc' ? 'ASC' : 'DESC';
    const orderBy =
      sortKey === 'key' ? `1 ${order}` : `"${sortKey}" ${order} NULLS LAST, 1`;
    params.push(limit);

    const rows = (await this.rows(
      `SELECT ${dimension.key} AS key${dimension.label ? `, ${dimension.label} AS label` : ''},
              ${METRICS.map(([name, expr]) => `${expr} AS "${name}"`).join(', ')},
              count(*) OVER ()::int AS groups
       FROM pim_products p ${dimension.join ?? ''} ${where}
       GROUP BY 1 ORDER BY ${orderBy} LIMIT $${params.length}`,
      params,
    )) as Array<Record<string, unknown>>;

    const columns = [
      'key',
      ...(dimension.label ? ['label'] : []),
      ...METRICS.map(([n]) => n),
    ];
    return {
      groupBy: dto.groupBy,
      groups: rows.length ? Number(rows[0].groups) : 0,
      columns,
      rows: rows.map((r) =>
        columns.map((c) => (typeof r[c] === 'bigint' ? Number(r[c]) : r[c])),
      ),
    };
  }

  // ── One product ───────────────────────────────────────────────────────

  async detail(id: string) {
    const [product] = await this.rows(
      `SELECT p.id::text AS id, p.sku, p.title, p.brand, p.mpn, p.car_make AS "carMake",
              p.category_id AS "categoryId", p.category_name AS "categoryPath",
              p.category_leaf AS category, p.price::float8 AS price, p.currency, p.quantity,
              p.images, p.image_count AS "imageCount", p.image_hosts AS "imageHosts",
              p.specifics, p.specifics_count AS "specificsCount", p.source,
              p.enrichment_source AS "enrichmentSource",
              p.source_created_at AS "sourceCreatedAt", p.source_updated_at AS "sourceUpdatedAt",
              p.description_text AS "descriptionText", p.description_kind AS "descriptionKind",
              p.description_template AS "descriptionTemplate", p.description_len AS "descriptionLength",
              p.description_unique_len AS "descriptionSpecificLength",
              p.description_flags AS "descriptionFlags", p.part_type AS "partType",
              p.part_type_basis AS "partTypeBasis", p.placement, p.country_of_origin AS country,
              p.item_condition AS condition, p.condition_basis AS "conditionBasis", p.make,
              p.year_from AS "yearFrom", p.year_to AS "yearTo", p.vin, p.donor_id AS "donorId",
              p.locale, p.primary_part_number AS "primaryPartNumber",
              p.quality_score AS "qualityScore", p.ebay_status AS "ebayStatus",
              p.enriched, p.imported_at AS "importedAt"
       FROM pim_products p WHERE p.id = $1`,
      [id],
    );
    if (!product) throw new NotFoundException('Product not found');

    const [issues, suggestions, partNumbers, siblings] = await Promise.all([
      this.rows(
        `SELECT code, detail FROM pim_product_issues WHERE product_id = $1`,
        [id],
      ),
      this.rows(
        `SELECT id::text AS id, field, rule, current_value AS "currentValue",
                suggested_value AS "suggestedValue", confidence::float8 AS confidence, status
         FROM pim_enrichment_suggestions WHERE product_id = $1 ORDER BY status, confidence DESC`,
        [id],
      ),
      this.rows(
        `SELECT number, kind, raw FROM pim_product_part_numbers WHERE product_id = $1 ORDER BY kind, number`,
        [id],
      ),
      product.primaryPartNumber
        ? this.rows(
            `SELECT p.id::text AS id, p.sku, p.title, p.brand, p.price::float8 AS price,
                    p.quantity, p.source, p.ebay_status AS "ebayStatus", p.quality_score AS "qualityScore"
             FROM pim_products p
             WHERE p.part_numbers && ARRAY[$1]::text[] AND p.id <> $2
             ORDER BY p.price NULLS LAST LIMIT 25`,
            [product.primaryPartNumber, id],
          )
        : [],
    ]);

    return {
      ...product,
      issues: (issues as Array<{ code: string; detail: unknown }>)
        .map((i) => ({ ...publicRule(i.code), detail: i.detail }))
        .sort((a, b) => severityOrder(a) - severityOrder(b)),
      suggestions: (suggestions as Array<Record<string, unknown>>).map((s) => ({
        ...s,
        label: PIM_SUGGESTION_RULES_BY_KEY.get(String(s.rule))?.label ?? s.rule,
        basis: PIM_SUGGESTION_RULES_BY_KEY.get(String(s.rule))?.basis ?? null,
      })),
      partNumbers,
      samePartOtherSkus: siblings,
    };
  }

  // ── Overview ──────────────────────────────────────────────────────────

  async overview() {
    const [[run], [running], [lastImport], [{ n: products }]] =
      await Promise.all([
        this.rows(
          `SELECT id, summary, finished_at AS "finishedAt", trigger FROM pim_analysis_runs
         WHERE status = 'completed' ORDER BY started_at DESC LIMIT 1`,
        ),
        this.rows(
          `SELECT id, started_at AS "startedAt" FROM pim_analysis_runs
         WHERE status = 'running' AND started_at > now() - interval '30 minutes'
         ORDER BY started_at DESC LIMIT 1`,
        ),
        this.rows(
          `SELECT file_name AS "fileName", file_size::float8 AS "fileSize", status,
                rows_read AS "rowsRead", rows_upserted AS "rowsUpserted",
                rows_skipped AS "rowsSkipped", started_at AS "startedAt",
                finished_at AS "finishedAt"
         FROM pim_import_batches ORDER BY started_at DESC LIMIT 1`,
        ),
        this.rows(`SELECT count(*)::int AS n FROM pim_products`),
      ]);
    return {
      products,
      summary: (run?.summary as PimSummary | undefined) ?? null,
      analysis: {
        finishedAt: run?.finishedAt ?? null,
        running: Boolean(running),
        runningSince: running?.startedAt ?? null,
      },
      lastImport: lastImport ?? null,
      rules: PIM_RULES.map((r) => publicRule(r.code)),
      suggestionRules: PIM_SUGGESTION_RULES.map(
        ({ rule, label, field, basis }) => ({
          rule,
          label,
          field,
          basis,
        }),
      ),
      notInSource: NOT_IN_SOURCE,
    };
  }

  // ── Analysis run ──────────────────────────────────────────────────────

  async startAnalysis(userId: string | null, trigger = 'manual') {
    await this.rows(
      `UPDATE pim_analysis_runs SET status = 'failed', finished_at = now(),
              error = 'Did not finish (server restarted or timed out)'
       WHERE status = 'running' AND started_at <= now() - interval '30 minutes'`,
    );
    const [active] = await this.rows(
      `SELECT id FROM pim_analysis_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1`,
    );
    if (active) return { started: false, runId: active.id as string };

    const [{ id }] = await this.rows(
      `INSERT INTO pim_analysis_runs (status, trigger, started_by) VALUES ('running', $1, $2) RETURNING id`,
      [trigger, userId],
    );
    void this.executeAnalysis(id as string);
    return { started: true, runId: id as string };
  }

  private async executeAnalysis(runId: string) {
    const runner = this.db.createQueryRunner();
    try {
      await runner.connect();
      await runner.startTransaction();
      // One transaction: readers keep the previous findings until the new set
      // is complete. The pool's 30 s statement timeout is lifted for it.
      await runner.query(`SET LOCAL statement_timeout = 0`);
      await runner.query(`SET LOCAL work_mem = '32MB'`);
      const lock = (await runner.query(
        `SELECT pg_try_advisory_xact_lock(hashtext('pim_analysis')) AS locked`,
      )) as PimRow[];
      if (lock[0]?.locked !== true)
        throw new Error('Another analysis run holds the lock');
      const query: PimQuery = (sql, params) => runner.query(sql, params);
      const result = await runPimAnalysis(query);
      await runner.commitTransaction();
      await this.rows(
        `UPDATE pim_analysis_runs SET status = 'completed', finished_at = now(),
           product_count = $2, issue_count = $3, suggestion_count = $4, summary = $5::jsonb
         WHERE id = $1`,
        [
          runId,
          result.productCount,
          result.issueCount,
          result.suggestionCount,
          JSON.stringify(result.summary),
        ],
      );
      this.facetCache.clear();
      this.logger.log(
        `PIM analysis ${runId}: ${result.productCount} products, ${result.issueCount} findings, ${result.suggestionCount} suggestions`,
      );
    } catch (error) {
      if (runner.isTransactionActive)
        await runner.rollbackTransaction().catch(() => undefined);
      const message = String((error as Error).message ?? error).slice(0, 2000);
      this.logger.error(`PIM analysis ${runId} failed: ${message}`);
      await this.rows(
        `UPDATE pim_analysis_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`,
        [runId, message],
      ).catch(() => undefined);
    } finally {
      await runner.release().catch(() => undefined);
    }
  }

  // ── Enrichment ────────────────────────────────────────────────────────

  async suggestions(dto: PimSuggestionQueryDto) {
    const clauses = [`s.status = $1`];
    const params: unknown[] = [dto.status ?? 'pending'];
    if (dto.rule) {
      params.push(dto.rule);
      clauses.push(`s.rule = $${params.length}`);
    }
    const where = `WHERE ${clauses.join(' AND ')}`;
    const pageSize = dto.pageSize ?? 50;
    const page = dto.page ?? 1;
    const [rows, [{ n }], groups] = await Promise.all([
      this.rows(
        `SELECT s.id::text AS id, s.product_id::text AS "productId", p.sku, p.title,
                s.field, s.rule, s.current_value AS "currentValue",
                s.suggested_value AS "suggestedValue", s.confidence::float8 AS confidence,
                s.status, s.decided_at AS "decidedAt"
         FROM pim_enrichment_suggestions s JOIN pim_products p ON p.id = s.product_id
         ${where} ORDER BY s.confidence DESC, s.id
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, (page - 1) * pageSize],
      ),
      this.rows(
        `SELECT count(*)::int AS n FROM pim_enrichment_suggestions s ${where}`,
        params,
      ),
      this.rows(
        `SELECT rule, count(*) FILTER (WHERE status = 'pending')::int AS pending,
                count(*) FILTER (WHERE status = 'applied')::int AS applied,
                count(*) FILTER (WHERE status = 'rejected')::int AS rejected,
                round(avg(confidence)::numeric, 2)::float8 AS confidence
         FROM pim_enrichment_suggestions GROUP BY rule`,
      ),
    ]);
    const byRule = new Map(
      (groups as Array<Record<string, unknown>>).map((g) => [
        String(g.rule),
        g,
      ]),
    );
    return {
      total: n,
      page,
      pageSize,
      items: rows,
      rules: PIM_SUGGESTION_RULES.map(({ rule, label, field, basis }) => ({
        rule,
        label,
        field,
        basis,
        pending: Number(byRule.get(rule)?.pending ?? 0),
        applied: Number(byRule.get(rule)?.applied ?? 0),
        rejected: Number(byRule.get(rule)?.rejected ?? 0),
        confidence:
          (byRule.get(rule)?.confidence as number | undefined) ?? null,
      })),
    };
  }

  private selection(dto: PimSuggestionDecisionDto): {
    sql: string;
    params: unknown[];
  } {
    const hasIds = Array.isArray(dto.ids) && dto.ids.length > 0;
    if (hasIds === Boolean(dto.rule))
      throw new BadRequestException('Give either ids or rule');
    if (dto.rule && !PIM_SUGGESTION_RULES_BY_KEY.has(dto.rule))
      throw new BadRequestException('Unknown rule');
    const params: unknown[] = [hasIds ? dto.ids : dto.rule];
    let sql = hasIds ? `id = ANY($1::bigint[])` : `rule = $1`;
    if (dto.minConfidence !== undefined) {
      params.push(dto.minConfidence);
      sql += ` AND confidence >= $2`;
    }
    return { sql: `status = 'pending' AND ${sql}`, params };
  }

  async rejectSuggestions(
    dto: PimSuggestionDecisionDto,
    userId: string | null,
  ) {
    const { sql, params } = this.selection(dto);
    const rows = await this.rows(
      `UPDATE pim_enrichment_suggestions SET status = 'rejected', decided_by = $${params.length + 1},
              decided_at = now() WHERE ${sql} RETURNING id`,
      [...params, userId],
    );
    return { rejected: rowCount(rows) };
  }

  /**
   * Writes the chosen suggestions into the products. Set-based, one
   * transaction. `enriched` records which rule filled which field, so the
   * value is shown as enriched and a later import does not blank it.
   */
  async applySuggestions(dto: PimSuggestionDecisionDto, userId: string | null) {
    const { sql, params } = this.selection(dto);
    const runner = this.db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await runner.query(`SET LOCAL statement_timeout = '120s'`);
      const marked: unknown = await runner.query(
        `UPDATE pim_enrichment_suggestions SET status = 'applying' WHERE ${sql} RETURNING id`,
        params,
      );
      const applied = rowCount(marked);
      if (applied > 0) {
        // The best suggestion per product and field wins when two rules compete.
        const pick = (field: string) => `
          SELECT DISTINCT ON (product_id) product_id, suggested_value, rule
          FROM pim_enrichment_suggestions
          WHERE status = 'applying' AND field = '${field}'
          ORDER BY product_id, confidence DESC`;
        for (const column of PIM_ENRICHABLE_COLUMNS) {
          const extra =
            column === 'category_name'
              ? `, category_leaf = (string_to_array(s.suggested_value, ':'))[array_length(string_to_array(s.suggested_value, ':'), 1)],
                   category_root = CASE WHEN position(':' IN s.suggested_value) > 0 THEN split_part(s.suggested_value, ':', 1) END,
                   category_depth = array_length(string_to_array(s.suggested_value, ':'), 1)`
              : '';
          await runner.query(
            `UPDATE pim_products p
             SET ${column} = s.suggested_value${extra},
                 enriched = p.enriched || jsonb_build_object('${column}', s.rule),
                 updated_at = now()
             FROM (${pick(column)}) s WHERE s.product_id = p.id`,
          );
        }
        // A new mpn is also a new searchable part number.
        await runner.query(
          `INSERT INTO pim_product_part_numbers (product_id, number, kind, raw)
           SELECT s.product_id, regexp_replace(upper(part), '[^A-Z0-9]', '', 'g'), 'mpn', btrim(part)
           FROM (${pick('mpn')}) s, regexp_split_to_table(s.suggested_value, '[,;|]') AS part
           WHERE length(regexp_replace(upper(part), '[^A-Z0-9]', '', 'g')) BETWEEN 4 AND 30
           ON CONFLICT DO NOTHING`,
        );
        await runner.query(
          `UPDATE pim_products p
           SET part_numbers = n.numbers,
               primary_part_number = coalesce(p.primary_part_number, n.numbers[1])
           FROM (SELECT x.product_id, array_agg(DISTINCT x.number) AS numbers
                 FROM pim_product_part_numbers x
                 WHERE x.product_id IN (SELECT product_id FROM (${pick('mpn')}) m)
                 GROUP BY x.product_id) n
           WHERE n.product_id = p.id`,
        );

        const specifics = `
          SELECT DISTINCT ON (product_id, field) product_id, substr(field, 11) AS name,
                 field, suggested_value, rule
          FROM pim_enrichment_suggestions
          WHERE status = 'applying' AND field LIKE 'specifics.%'
          ORDER BY product_id, field, confidence DESC`;
        await runner.query(
          `UPDATE pim_products p
           SET specifics = p.specifics || s.obj,
               specifics_count = (SELECT count(*) FROM jsonb_object_keys(p.specifics || s.obj)),
               enriched = p.enriched || s.marks,
               updated_at = now()
           FROM (SELECT product_id,
                        jsonb_object_agg(name, jsonb_build_array(suggested_value)) AS obj,
                        jsonb_object_agg(field, rule) AS marks
                 FROM (${specifics}) t GROUP BY product_id) s
           WHERE s.product_id = p.id`,
        );
        await runner.query(
          `INSERT INTO pim_product_specifics (product_id, name, value)
           SELECT product_id, name, suggested_value FROM (${specifics}) t
           ON CONFLICT DO NOTHING`,
        );
        await runner.query(
          `UPDATE pim_enrichment_suggestions SET status = 'applied', decided_by = $1, decided_at = now()
           WHERE status = 'applying'`,
          [userId],
        );
      }
      await runner.commitTransaction();
      this.facetCache.clear();
      // Findings and scores depend on the values just written.
      const analysis =
        applied > 0 ? await this.startAnalysis(userId, 'enrichment') : null;
      return { applied, analysisStarted: analysis?.started ?? false };
    } catch (error) {
      await runner.rollbackTransaction().catch(() => undefined);
      throw error;
    } finally {
      await runner.release();
    }
  }
}

/** node-postgres returns `[rows, count]` for UPDATE … RETURNING through TypeORM. */
function rowCount(result: unknown): number {
  if (
    Array.isArray(result) &&
    result.length === 2 &&
    Array.isArray(result[0]) &&
    typeof result[1] === 'number'
  )
    return result[1];
  return Array.isArray(result) ? result.length : 0;
}

function publicRule(code: string) {
  const rule = PIM_RULES_BY_CODE.get(code);
  return rule
    ? {
        code,
        label: rule.label,
        kind: rule.kind,
        severity: rule.severity,
        ebay: rule.ebay,
        weight: rule.weight,
        fix: rule.fix,
      }
    : {
        code,
        label: code,
        kind: 'anomaly',
        severity: 'info',
        ebay: null,
        weight: 0,
        fix: '',
      };
}

const severityOrder = (rule: { ebay: string | null; severity: string }) =>
  (rule.ebay === 'blocker' ? 0 : rule.ebay === 'optimize' ? 10 : 20) +
  (rule.severity === 'critical' ? 0 : rule.severity === 'warning' ? 1 : 2);
