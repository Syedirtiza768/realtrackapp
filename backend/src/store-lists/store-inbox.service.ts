import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import type {
  BuyerQuestion,
  ConversationPart,
  InboxQuestion,
} from '../channels/ebay/ebay-trading-desk.util.js';
import {
  AnthropicBillingError,
  AnthropicService,
} from '../common/anthropic/anthropic.service.js';
import { parseJsonText } from '../fashion-batch-publish/fashion-enrichment.service.js';
import { measurementsOf, measurementText } from './auto-message.util.js';
import {
  DRAFT_SCHEMA,
  DRAFT_SYSTEM,
  draftPrompt,
  factsText,
  PERSON_REASON,
  personResult,
  personTopicOf,
  readDraft,
  type DraftFacts,
  type DraftResult,
  type OrderFact,
} from './reply-draft.util.js';
import { StoreBuyersService } from './store-buyers.service.js';
import type {
  ConversationQueryDto,
  InboxQueryDto,
  ReplyDraftDto,
  ReplyDraftsSwitchDto,
} from './store-inbox.dto.js';
import { StoreListsService } from './store-lists.service.js';

/** An order's status can change, so an older draft is written anew. */
const DRAFT_HOURS = 6;
/** Orders this old no longer explain a question. */
const ORDER_DAYS = 120;

export type ReplyDraft = DraftResult & { id: string; createdAt: Date };

export type InboxRow = BuyerQuestion & {
  storeId: string;
  /** eBay lists it as unanswered, but someone replied in eBay's own messages. */
  repliedOnEbay: boolean;
  /** The buyer's newest order in this store, of the same item when there is one. */
  order: { number: string; status: string | null; sameItem: boolean } | null;
};

const DRAFT_COLUMNS = `id, topic, needs_person AS "needsPerson", reason, missing, body, translation,
  check_numbers AS "checkNumbers", created_at AS "createdAt"`;

/**
 * One inbox for every Fashion store: all buyer questions in one list, and
 * answers drafted by Claude that a person reads and sends. Nothing here sends
 * anything to a buyer; that is StoreBuyersService.answerQuestion.
 * Rules: docs/product/store-inbox.md.
 */
@Injectable()
export class StoreInboxService {
  private readonly logger = new Logger(StoreInboxService.name);
  /** A page that asks twice gets the same draft, not two. */
  private readonly writing = new Map<string, Promise<ReplyDraft>>();

  constructor(
    private readonly db: DataSource,
    private readonly lists: StoreListsService,
    private readonly buyers: StoreBuyersService,
    private readonly claude: AnthropicService,
  ) {}

  // ─── The list ───

  async list(user: User, query: InboxQueryDto) {
    const org = query.organizationId;
    const { stores, disconnected } = await this.lists.stores(user, org);
    const status = query.status ?? 'waiting';
    const days = query.days ?? 30;
    const read = await Promise.all(
      stores.map(async (s) => {
        try {
          const [found, inbox] = await Promise.all([
            this.buyers.allQuestions(user, s.storeId, {
              organizationId: org,
              status,
              days,
              refresh: query.refresh,
            }),
            // Only adds the "replied on eBay" mark; the list stands without it.
            this.buyers
              .inboxQuestions(
                user,
                org,
                s.storeId,
                days,
                query.refresh === 'yes',
              )
              .catch((): InboxQuestion[] => []),
          ]);
          return { store: s, found, inbox, error: null };
        } catch (err) {
          // One store that can't be read must not hide the others.
          return {
            store: s,
            found: null,
            inbox: [] as InboxQuestion[],
            error:
              err instanceof HttpException
                ? err.message
                : 'This store could not be read.',
          };
        }
      }),
    );
    const orders = await this.ordersOf(
      read.flatMap((r) =>
        (r.found?.items ?? []).map((q) => ({
          storeId: r.store.storeId,
          buyer: q.buyer,
        })),
      ),
    );
    const items: InboxRow[] = read.flatMap(({ store, found, inbox }) => {
      const replied = new Set(
        inbox.filter((m) => m.replied).map((m) => m.questionId),
      );
      return (found?.items ?? []).map((q) => {
        const theirs =
          orders.get(`${store.storeId}:${q.buyer.toLowerCase()}`) ?? [];
        const same = theirs.find(
          (o) => q.itemId && o.itemIds.includes(q.itemId),
        );
        const order = same ?? theirs[0];
        return {
          ...q,
          storeId: store.storeId,
          repliedOnEbay: q.status !== 'Answered' && replied.has(q.messageId),
          order: order
            ? {
                number: order.number,
                status: order.status,
                sameItem: Boolean(same),
              }
            : null,
        };
      });
    });
    const open = (q: InboxRow) => q.status !== 'Answered' && !q.repliedOnEbay;
    // Unanswered first, the one that waits longest on top; then the newest.
    items.sort((a, b) => {
      if (open(a) !== open(b)) return open(a) ? -1 : 1;
      const [x, y] = [a.askedAt ?? '', b.askedAt ?? ''];
      return open(a) ? x.localeCompare(y) : y.localeCompare(x);
    });
    const drafts = await this.draftStats(stores.map((s) => s.storeId));
    return {
      items,
      waiting: items.filter(open).length,
      stores: read.map(({ store, found, error }) => ({
        storeId: store.storeId,
        storeName: store.storeName,
        marketplaceId: store.marketplaceId,
        canEdit: store.canEdit,
        waiting: items.filter((q) => q.storeId === store.storeId && open(q))
          .length,
        more: found?.more ?? false,
        error,
        drafts: drafts.get(store.storeId) ?? { on: false, sent: 0, asIs: 0 },
      })),
      disconnected,
      draftsReady: this.claude.isConfigured(),
      days,
      readAt:
        read
          .map((r) => r.found?.readAt)
          .filter((t): t is string => Boolean(t))
          .sort()[0] ?? null,
    };
  }

  private async ordersOf(who: Array<{ storeId: string; buyer: string }>) {
    const out = new Map<
      string,
      Array<{ number: string; status: string | null; itemIds: string[] }>
    >();
    if (!who.length) return out;
    const rows = await this.db.query<
      Array<{
        storeId: string;
        buyer: string;
        number: string;
        status: string | null;
        itemIds: string[];
      }>
    >(
      `SELECT o.store_id AS "storeId", lower(o.buyer_username) AS buyer, o.external_order_id AS number,
              o.channel_status AS status,
              ARRAY(SELECT i.external_listing_id FROM order_items i
                     WHERE i.order_id = o.id AND i.external_listing_id IS NOT NULL) AS "itemIds"
         FROM orders o
        WHERE o.store_id = ANY($1::uuid[]) AND o.channel = 'ebay' AND lower(o.buyer_username) = ANY($2::text[])
          AND o.ordered_at > now() - $3 * interval '1 day'
        ORDER BY o.ordered_at DESC`,
      [
        [...new Set(who.map((w) => w.storeId))],
        [...new Set(who.map((w) => w.buyer.toLowerCase()))],
        ORDER_DAYS,
      ],
    );
    for (const { storeId, buyer, ...order } of rows) {
      const key = `${storeId}:${buyer}`;
      out.set(key, [...(out.get(key) ?? []), order]);
    }
    return out;
  }

  /** Per store: whether drafts are on, and how many went out unchanged in 30 days. */
  private async draftStats(storeIds: string[]) {
    const rows = await this.db.query<
      Array<{ storeId: string; on: boolean; sent: number; asIs: number }>
    >(
      `SELECT s.id AS "storeId", COALESCE(m.reply_drafts, false) AS "on",
              count(d.id)::int AS sent, (count(d.id) FILTER (WHERE d.sent_body = d.body))::int AS "asIs"
         FROM stores s
         LEFT JOIN store_message_settings m ON m.store_id = s.id
         LEFT JOIN store_reply_drafts d ON d.store_id = s.id AND d.body IS NOT NULL
               AND d.sent_at > now() - interval '30 days'
        WHERE s.id = ANY($1::uuid[]) GROUP BY s.id, m.reply_drafts`,
      [storeIds],
    );
    return new Map(rows.map(({ storeId, ...r }) => [storeId, r]));
  }

  // ─── One question ───

  async conversation(user: User, storeId: string, query: ConversationQueryDto) {
    return {
      items: await this.buyers.conversation(
        user,
        query.organizationId,
        storeId,
        query.messageId,
        query.days ?? 30,
      ),
    };
  }

  async setDrafts(user: User, storeId: string, dto: ReplyDraftsSwitchDto) {
    await this.lists.resolveStore(user, dto.organizationId, storeId, 'operate');
    await this.db.query(
      `INSERT INTO store_message_settings (store_id, organization_id, reply_drafts, updated_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (store_id) DO UPDATE SET reply_drafts = EXCLUDED.reply_drafts,
         updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [storeId, dto.organizationId, dto.enabled, user.id],
    );
    this.logger.log(
      `Reply drafts of store ${storeId} switched ${dto.enabled ? 'on' : 'off'} by ${user.id}`,
    );
    return { enabled: dto.enabled };
  }

  /** A draft for one question; it goes into the answer box, never to the buyer. */
  async draft(
    user: User,
    storeId: string,
    dto: ReplyDraftDto,
  ): Promise<ReplyDraft> {
    const org = dto.organizationId;
    // Someone who may not answer in this store has no use for a draft.
    await this.lists.resolveStore(user, org, storeId, 'operate');
    const [settings] = await this.db.query<Array<{ on: boolean }>>(
      `SELECT reply_drafts AS "on" FROM store_message_settings WHERE store_id = $1`,
      [storeId],
    );
    if (!settings?.on)
      throw new BadRequestException(
        'Reply drafts are switched off for this store.',
      );
    if (!dto.again) {
      const [last] = await this.db.query<ReplyDraft[]>(
        `SELECT ${DRAFT_COLUMNS} FROM store_reply_drafts
          WHERE store_id = $1 AND message_id = $2 AND sent_at IS NULL
            AND created_at > now() - ${DRAFT_HOURS} * interval '1 hour'
          ORDER BY created_at DESC LIMIT 1`,
        [storeId, dto.messageId],
      );
      if (last) return last;
    }
    const key = `${storeId}:${dto.messageId}`;
    const running = this.writing.get(key);
    if (running) return running;
    const work = this.write(user, storeId, dto).finally(() =>
      this.writing.delete(key),
    );
    this.writing.set(key, work);
    return work;
  }

  private async write(
    user: User,
    storeId: string,
    dto: ReplyDraftDto,
  ): Promise<ReplyDraft> {
    const org = dto.organizationId;
    const { question, toAnswer } = await this.find(user, storeId, dto);
    const topic = personTopicOf(toAnswer.join('\n'));
    const result = topic
      ? personResult(topic, PERSON_REASON[topic])
      : await this.ask(user, org, storeId, question, toAnswer, dto.days ?? 30);
    const [saved] = await this.db.query<ReplyDraft[]>(
      `INSERT INTO store_reply_drafts (organization_id, store_id, message_id, item_id, topic, needs_person,
         reason, missing, body, translation, check_numbers, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING ${DRAFT_COLUMNS}`,
      [
        org,
        storeId,
        question.messageId,
        question.itemId,
        result.topic,
        result.needsPerson,
        result.reason,
        result.missing,
        result.body,
        result.translation,
        result.checkNumbers,
        user.id,
      ],
    );
    return saved;
  }

  /**
   * The question as eBay has it, not as the page sent it, with the same
   * buyer's other unanswered messages about the item: one answer covers them.
   */
  private async find(user: User, storeId: string, dto: ReplyDraftDto) {
    const days = dto.days ?? 30;
    for (const status of ['waiting', 'all'] as const) {
      const { items } = await this.buyers.allQuestions(user, storeId, {
        organizationId: dto.organizationId,
        status,
        days,
      });
      const question = items.find((q) => q.messageId === dto.messageId);
      if (!question) continue;
      const toAnswer = items
        .filter(
          (q) =>
            q === question ||
            (q.status !== 'Answered' &&
              q.buyer === question.buyer &&
              q.itemId === question.itemId),
        )
        .sort((a, b) => (a.askedAt ?? '').localeCompare(b.askedAt ?? ''))
        .map((q) => q.body);
      return { question, toAnswer };
    }
    throw new BadRequestException(
      'eBay no longer lists this question. Read the list again.',
    );
  }

  private async ask(
    user: User,
    org: string,
    storeId: string,
    question: BuyerQuestion,
    toAnswer: string[],
    days: number,
  ): Promise<DraftResult> {
    if (!this.claude.isConfigured())
      throw new BadRequestException(
        'Drafts need the Anthropic key, which is not set on the server. Write the answer yourself.',
      );
    const [facts, earlier] = await Promise.all([
      this.facts(user, org, storeId, question),
      // Without it the draft only knows the question, which is still useful.
      this.buyers
        .conversation(user, org, storeId, question.messageId, days)
        // An address a buyer once wrote is not needed for an answer.
        .then((parts) =>
          parts.filter((p) => personTopicOf(p.text) !== 'address_change'),
        )
        .catch((): ConversationPart[] => []),
    ]);
    const prompt = draftPrompt(facts, earlier, toAnswer);
    let response: Anthropic.Message;
    try {
      response = await this.claude.create({
        max_tokens: 8000,
        system: DRAFT_SYSTEM,
        messages: [{ role: 'user', content: prompt }],
        jsonSchema: DRAFT_SCHEMA,
      });
    } catch (err) {
      this.logger.warn(`Draft not written: ${(err as Error).message}`);
      throw new BadRequestException(
        err instanceof AnthropicBillingError
          ? 'The Anthropic account is out of credit, so there is no draft. Write the answer yourself.'
          : 'Claude could not be reached, so there is no draft. Try again, or write the answer yourself.',
      );
    }
    if (response.stop_reason === 'refusal')
      return personResult('other', 'Claude left this one to a person.');
    try {
      if (response.stop_reason !== 'end_turn')
        throw new Error(`stopped with ${response.stop_reason}`);
      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('');
      // Numbers may come from the facts, the buyer, or what we wrote before.
      const given = [
        factsText(facts),
        ...toAnswer,
        ...earlier.map((p) => p.text),
      ].join('\n');
      return readDraft(parseJsonText(text), given);
    } catch (err) {
      this.logger.warn(`Draft not usable: ${(err as Error).message}`);
      throw new BadRequestException(
        'Claude did not finish the draft. Try again, or write the answer yourself.',
      );
    }
  }

  /** What Omni and eBay know about the item and this buyer's orders in this store. */
  private async facts(
    user: User,
    org: string,
    storeId: string,
    question: BuyerQuestion,
  ): Promise<DraftFacts> {
    const [[store], listing, orders] = await Promise.all([
      this.db.query<Array<{ storeName: string }>>(
        `SELECT store_name AS "storeName" FROM stores WHERE id = $1`,
        [storeId],
      ),
      question.itemId
        ? this.buyers
            .listingFacts(user, org, storeId, question.itemId)
            .catch(() => null)
        : null,
      this.db.query<
        Array<
          Omit<OrderFact, 'sameItem'> & {
            itemId: string | null;
            sku: string | null;
          }
        >
      >(
        `SELECT i.title AS item, i.external_listing_id AS "itemId", i.sku, o.channel_status AS status,
                to_json(o.ordered_at)#>>'{}' AS "orderedAt", to_json(o.ship_by)#>>'{}' AS "shipBy",
                to_json(o.shipped_at)#>>'{}' AS "shippedAt", to_json(o.delivered_at)#>>'{}' AS "deliveredAt",
                o.tracking_carrier AS carrier, o.tracking_number AS "trackingNumber"
           FROM orders o JOIN order_items i ON i.order_id = o.id
          WHERE o.store_id = $1 AND o.channel = 'ebay' AND lower(o.buyer_username) = lower($2)
            AND o.ordered_at > now() - $3 * interval '1 day'
          ORDER BY o.ordered_at DESC LIMIT 10`,
        [storeId, question.buyer, ORDER_DAYS],
      ),
    ]);
    const sku =
      listing?.sku ??
      orders.find((o) => o.itemId && o.itemId === question.itemId)?.sku;
    const [product] = sku
      ? await this.db.query<
          Array<{ attributes: Record<string, unknown> | null }>
        >(
          `SELECT vertical_attributes AS attributes FROM catalog_products
            WHERE sku = $1 AND vertical = 'fashion' AND (organization_id = $2 OR organization_id IS NULL)
            ORDER BY "updatedAt" DESC LIMIT 1`,
          [sku, org],
        )
      : [];
    const measured = measurementsOf(product?.attributes ?? null);
    return {
      storeName: store.storeName,
      today: new Date().toISOString().slice(0, 10),
      listing,
      // Values without a sure unit are worse than none.
      measurements:
        measured.state === 'ok'
          ? measurementText([
              { title: question.itemTitle ?? '', measurements: measured },
            ])
          : null,
      orders: orders.map((o) => ({
        item: o.item,
        sameItem: Boolean(o.itemId && o.itemId === question.itemId),
        status: o.status,
        orderedAt: o.orderedAt,
        shipBy: o.shipBy,
        shippedAt: o.shippedAt,
        carrier: o.carrier,
        trackingNumber: o.trackingNumber,
        deliveredAt: o.deliveredAt,
      })),
    };
  }
}
