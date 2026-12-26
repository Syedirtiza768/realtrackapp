import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import { EbayTradingApiService } from '../channels/ebay/ebay-trading-api.service.js';
import {
  assertTradingOk,
  awaitingFeedbackRequest,
  bestOffersRequest,
  feedbackRequest,
  inboxRequest,
  inboxText,
  inboxTextRequest,
  leaveFeedbackRequest,
  listingFactsRequest,
  markInboxRequest,
  memberMessagesRequest,
  messageToBuyerRequest,
  offerAnswerResult,
  parseAwaitingFeedback,
  parseBestOffers,
  parseConversation,
  parseFeedback,
  parseInbox,
  parseInboxQuestions,
  parseListingFacts,
  parseMemberMessages,
  replyToFeedbackRequest,
  replyToQuestionRequest,
  respondToOfferRequest,
  TradingRefusal,
  type BuyerQuestion,
  type ConversationPart,
  type InboxQuestion,
  type ListingFacts,
  type OfferAnswer,
} from '../channels/ebay/ebay-trading-desk.util.js';
import { EbayTradingQuotaService } from '../integrations/ebay/services/ebay-trading-quota.service.js';
import type {
  AnswerOfferDto,
  AnswerQuestionDto,
  DeskPageQueryDto,
  FeedbackQueryDto,
  LeaveFeedbackDto,
  MessageBuyerDto,
  QuestionsQueryDto,
  ReplyToFeedbackDto,
} from './store-desk.dto.js';
import type { StoreRow } from './store-lists.service.js';
import { StoreOrderActionsService } from './store-order-actions.service.js';

/** A list read from eBay is shown again for this long before it is read anew. */
const CACHE_MS = 2 * 60_000;
/** Reading lists stops when this few Trading calls are left for the day… */
export const DESK_READ_RESERVE = 500;
/** …answers to buyers go on until this few are left. */
export const DESK_ANSWER_RESERVE = 50;
/** Pages of 100 read at most for one store's questions, or its inbox. */
const QUESTION_PAGES = 6;

/**
 * Buyer questions, the eBay inbox, best offers and feedback of one store,
 * for every vertical. Everything is read from eBay when the view opens (and
 * kept for two minutes); nothing is stored but the log of what was sent.
 * Rules: docs/product/store-workspace.md, release C.
 */
@Injectable()
export class StoreBuyersService {
  private readonly logger = new Logger(StoreBuyersService.name);
  private readonly cache = new Map<
    string,
    { at: number; value: Promise<unknown> }
  >();

  constructor(
    private readonly db: DataSource,
    private readonly actions: StoreOrderActionsService,
    private readonly trading: EbayTradingApiService,
    private readonly quota: EbayTradingQuotaService,
  ) {}

  // ─── Shared ───

  private async allowance(reserve: number): Promise<void> {
    let left: { remaining: number; reset: Date };
    try {
      left = await this.quota.getPublishCapacity();
    } catch {
      return; // The allowance can't be read: one call is still worth trying.
    }
    if (left.remaining < reserve)
      throw new BadRequestException(
        `Too few eBay calls are left for today, so this is paused to keep order syncing running. The allowance resets at ${left.reset.toISOString()}.`,
      );
  }

  private async ask(
    store: StoreRow,
    call: string,
    inner: string,
  ): Promise<string> {
    return assertTradingOk(
      await this.trading.call(store.storeId, call, inner, store.marketplaceId),
    );
  }

  /** A read: eBay's own words when it refuses, never a bare server error. */
  private async read<T>(
    key: string,
    refresh: boolean,
    load: () => Promise<T>,
  ): Promise<T & { readAt: string }> {
    const last = this.cache.get(key);
    if (last && !refresh && Date.now() - last.at < CACHE_MS)
      return last.value as Promise<T & { readAt: string }>;
    const value = (async () => {
      await this.allowance(DESK_READ_RESERVE);
      try {
        return { ...(await load()), readAt: new Date().toISOString() };
      } catch (err) {
        if (err instanceof HttpException) throw err;
        if (err instanceof TradingRefusal)
          throw new BadRequestException(err.message);
        this.logger.warn(`${key} not read: ${(err as Error).message}`);
        throw new BadRequestException(
          'eBay could not be reached. Try again in a minute.',
        );
      }
    })();
    this.cache.set(key, { at: Date.now(), value });
    value.catch(() => this.cache.delete(key));
    if (this.cache.size > 500)
      for (const [k, v] of this.cache)
        if (Date.now() - v.at > CACHE_MS) this.cache.delete(k);
    return value;
  }

  private forget(storeId: string, kind: string): void {
    for (const key of this.cache.keys())
      if (key.startsWith(`${storeId}:${kind}`)) this.cache.delete(key);
  }

  /** Sends one thing to eBay, logged with who asked and what eBay said. */
  private async send(
    user: User,
    org: string,
    store: StoreRow,
    what: { subject: string; action: string; payload: object },
    call: string,
    inner: string,
    done: string,
    check?: (xml: string) => string | null,
  ): Promise<{ result: string }> {
    await this.allowance(DESK_ANSWER_RESERVE);
    return this.actions.run(
      user,
      org,
      store.storeId,
      { ...what, externalOrderId: null },
      async () => {
        try {
          const xml = await this.ask(store, call, inner);
          const refused = check?.(xml);
          if (refused) throw new TradingRefusal(refused);
          return done;
        } catch (err) {
          if (err instanceof TradingRefusal)
            throw new BadRequestException(err.message);
          throw err;
        }
      },
    );
  }

  /** The newest things sent to buyers from this store. */
  async log(user: User, org: string, storeId: string) {
    await this.actions.store(user, org, storeId, 'view');
    return this.db.query<Array<Record<string, unknown>>>(
      `SELECT a.id, a.subject, a.action, a.status, a.result, a.created_at AS "createdAt",
              COALESCE(NULLIF(trim(u.name), ''), u.email) AS "by"
         FROM store_order_actions a LEFT JOIN users u ON u.id = a.requested_by
        WHERE a.store_id = $1 AND a.subject ~ '^(question|buyer|offer|feedback):'
        ORDER BY a.created_at DESC LIMIT 100`,
      [storeId],
    );
  }

  // ─── Questions from buyers ───

  async questions(user: User, storeId: string, query: QuestionsQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const status = query.status ?? 'waiting';
    const days = query.days ?? 30;
    const page = query.page ?? 1;
    return this.read(
      `${storeId}:questions:${status}:${days}:${page}`,
      query.refresh === 'yes',
      async () => {
        const to = new Date();
        const xml = await this.ask(
          store,
          'GetMemberMessages',
          memberMessagesRequest({
            from: new Date(to.getTime() - days * 24 * 3600_000),
            to,
            status:
              status === 'waiting'
                ? 'Unanswered'
                : status === 'answered'
                  ? 'Answered'
                  : undefined,
            page,
          }),
        );
        const found = parseMemberMessages(xml);
        return {
          // Newest first; eBay answers oldest first.
          items: found.questions.sort((a, b) =>
            (b.askedAt ?? '').localeCompare(a.askedAt ?? ''),
          ),
          total: found.total,
          pages: found.pages,
          page,
          days,
        };
      },
    );
  }

  /**
   * Every question of the period, not one page of it: eBay sends the oldest
   * first, so page 1 alone would leave out the newest.
   */
  async allQuestions(
    user: User,
    storeId: string,
    query: Omit<QuestionsQueryDto, 'page'>,
  ): Promise<{ items: BuyerQuestion[]; more: boolean; readAt: string }> {
    const first = await this.questions(user, storeId, { ...query, page: 1 });
    const last = Math.min(first.pages, QUESTION_PAGES);
    const rest = await Promise.all(
      Array.from({ length: Math.max(0, last - 1) }, (_, i) =>
        // From the end, so that a cut-off list misses the oldest.
        this.questions(user, storeId, { ...query, page: first.pages - i }),
      ),
    );
    const seen = new Map(
      [first, ...rest].flatMap((p) => p.items).map((q) => [q.messageId, q]),
    );
    return {
      items: [...seen.values()],
      more: first.pages > QUESTION_PAGES,
      readAt: first.readAt,
    };
  }

  /** The number each question has in the eBay inbox, and whether it was replied to there. */
  async inboxQuestions(
    user: User,
    org: string,
    storeId: string,
    days: number,
    refresh = false,
  ): Promise<InboxQuestion[]> {
    const store = await this.actions.store(user, org, storeId, 'view');
    const found = await this.read(
      `${storeId}:inboxquestions:${days}`,
      refresh,
      async () => {
        const to = new Date();
        const from = new Date(to.getTime() - days * 24 * 3600_000);
        const items: InboxQuestion[] = [];
        // eBay gives no total for the inbox: a full page means there is more.
        for (let page = 1; page <= QUESTION_PAGES; page++) {
          const xml = await this.ask(
            store,
            'GetMyMessages',
            inboxRequest({ from, to, page }),
          );
          items.push(...parseInboxQuestions(xml));
          if (parseInbox(xml).length < 100) break;
        }
        return { items };
      },
    );
    return found.items;
  }

  /** What was written before a question; reading it does not mark it as read. */
  async conversation(
    user: User,
    org: string,
    storeId: string,
    questionId: string,
    days: number,
  ): Promise<ConversationPart[]> {
    const known = await this.inboxQuestions(user, org, storeId, days);
    const match = known.find((m) => m.questionId === questionId);
    if (!match) return [];
    const store = await this.actions.store(user, org, storeId, 'view');
    const found = await this.read(
      `${storeId}:conversation:${match.messageId}`,
      false,
      async () => ({
        items: parseConversation(
          await this.ask(
            store,
            'GetMyMessages',
            inboxTextRequest([match.messageId]),
          ),
        ),
      }),
    );
    return found.items;
  }

  /** What the listing says right now; null when eBay no longer has it. */
  async listingFacts(
    user: User,
    org: string,
    storeId: string,
    itemId: string,
  ): Promise<ListingFacts | null> {
    const store = await this.actions.store(user, org, storeId, 'view');
    const found = await this.read(
      `${storeId}:listing:${itemId}`,
      false,
      async () => ({
        facts: parseListingFacts(
          await this.ask(store, 'GetItem', listingFactsRequest(itemId)),
        ),
      }),
    );
    return found.facts;
  }

  async answerQuestion(user: User, storeId: string, dto: AnswerQuestionDto) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    const out = await this.send(
      user,
      dto.organizationId,
      store,
      {
        subject: `question:${dto.messageId}`,
        action: 'answer_question',
        payload: {
          buyer: dto.buyer,
          itemId: dto.itemId ?? null,
          body: dto.body,
          showOnListing: dto.showOnListing === true,
        },
      },
      'AddMemberMessageRTQ',
      replyToQuestionRequest({
        parentMessageId: dto.messageId,
        buyer: dto.buyer,
        body: dto.body.trim(),
        itemId: dto.itemId,
        showOnListing: dto.showOnListing,
      }),
      'Answer sent to the buyer',
    );
    this.forget(storeId, 'questions');
    this.forget(storeId, 'inboxquestions');
    // Next to the draft it began as, if there was one. The answer is out, so
    // a failure here must not look like a failed answer.
    await this.db
      .query(
        `UPDATE store_reply_drafts SET sent_body = $3, sent_at = now(), sent_by = $4
          WHERE id = (SELECT id FROM store_reply_drafts WHERE store_id = $1 AND message_id = $2
                       ORDER BY created_at DESC LIMIT 1) AND sent_at IS NULL`,
        [storeId, dto.messageId, dto.body.trim(), user.id],
      )
      .catch((err: Error) =>
        this.logger.warn(
          `Answer to ${dto.messageId} not kept next to its draft: ${err.message}`,
        ),
      );
    return out;
  }

  /** A new message to the buyer of one of the store's orders. */
  async messageBuyer(user: User, storeId: string, dto: MessageBuyerDto) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    // Only someone who bought the item from this store can be written to.
    const [sale] = await this.db.query<Array<{ id: string }>>(
      `SELECT o.id FROM orders o JOIN order_items i ON i.order_id = o.id
        WHERE o.store_id = $1 AND o.channel = 'ebay' AND lower(o.buyer_username) = lower($2)
          AND i.external_listing_id = $3 LIMIT 1`,
      [storeId, dto.buyer, dto.itemId],
    );
    if (!sale)
      throw new BadRequestException(
        'No order of this store has that buyer and item. A message can only go to the buyer of an order.',
      );
    return this.send(
      user,
      dto.organizationId,
      store,
      {
        subject: `buyer:${dto.buyer}:${dto.itemId}`.slice(0, 120),
        action: 'message_buyer',
        payload: {
          buyer: dto.buyer,
          itemId: dto.itemId,
          subject: dto.subject,
          body: dto.body,
          topic: dto.topic ?? 'General',
        },
      },
      'AddMemberMessageAAQToPartner',
      messageToBuyerRequest({
        itemId: dto.itemId,
        buyer: dto.buyer,
        subject: dto.subject.trim(),
        body: dto.body.trim(),
        topic: dto.topic,
      }),
      'Message sent to the buyer',
    );
  }

  // ─── The eBay inbox ───

  async inbox(user: User, storeId: string, query: QuestionsQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const days = query.days ?? 30;
    const page = query.page ?? 1;
    return this.read(
      `${storeId}:inbox:${days}:${page}`,
      query.refresh === 'yes',
      async () => {
        const to = new Date();
        const xml = await this.ask(
          store,
          'GetMyMessages',
          inboxRequest({
            from: new Date(to.getTime() - days * 24 * 3600_000),
            to,
            page,
          }),
        );
        const items = parseInbox(xml);
        return {
          items,
          unread: items.filter((m) => !m.read).length,
          page,
          days,
          // eBay gives no total for the inbox: a full page means there is more.
          more: items.length >= 100,
        };
      },
    );
  }

  /** The words of one inbox message; opening it marks it as read on eBay. */
  async inboxMessage(
    user: User,
    org: string,
    storeId: string,
    messageId: string,
  ) {
    const store = await this.actions.store(user, org, storeId, 'view');
    const found = await this.read(
      `${storeId}:inboxtext:${messageId}`,
      false,
      async () => {
        const xml = await this.ask(
          store,
          'GetMyMessages',
          inboxTextRequest([messageId]),
        );
        const [message] = inboxText(xml);
        if (!message)
          throw new BadRequestException(
            'eBay no longer has this message. It may have been deleted there.',
          );
        return message;
      },
    );
    // Best effort: a message that stays "unread" is no reason to hide its text.
    void this.ask(
      store,
      'ReviseMyMessages',
      markInboxRequest([messageId], true),
    )
      .then(() => this.forget(storeId, 'inbox:'))
      .catch((err: Error) =>
        this.logger.debug(
          `Message ${messageId} not marked read: ${err.message}`,
        ),
      );
    return found;
  }

  // ─── Best offers ───

  async offers(user: User, storeId: string, query: DeskPageQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    return this.read(
      `${storeId}:offers:${query.page ?? 1}`,
      query.refresh === 'yes',
      async () => {
        // eBay returns only offers still waiting when no listing is named.
        const xml = await this.ask(
          store,
          'GetBestOffers',
          bestOffersRequest({ status: 'Active', page: query.page }),
        );
        const items = parseBestOffers(xml).sort((a, b) =>
          (a.expiresAt ?? '').localeCompare(b.expiresAt ?? ''),
        );
        return { items, waiting: items.length };
      },
    );
  }

  async answerOffer(user: User, storeId: string, dto: AnswerOfferDto) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    let answer: OfferAnswer;
    if (dto.action === 'counter') {
      if (dto.price == null)
        throw new BadRequestException('Give the price of the counter-offer');
      if (dto.price <= dto.offered)
        throw new BadRequestException(
          'A counter-offer has to be above what the buyer offered. Accept the offer instead.',
        );
      answer = {
        action: 'Counter',
        price: dto.price,
        currency: dto.currency ?? store.currency,
        quantity: dto.quantity ?? 1,
        message: dto.message,
      };
    } else {
      answer = {
        action: dto.action === 'accept' ? 'Accept' : 'Decline',
        message: dto.message,
      };
    }
    const out = await this.send(
      user,
      dto.organizationId,
      store,
      {
        subject: `offer:${dto.offerId}`,
        action: `${dto.action}_offer`,
        payload: {
          itemId: dto.itemId,
          offered: dto.offered,
          price: dto.price ?? null,
          quantity: dto.quantity ?? null,
          message: dto.message ?? null,
        },
      },
      'RespondToBestOffer',
      respondToOfferRequest(dto.itemId, dto.offerId, answer),
      dto.action === 'accept'
        ? 'Offer accepted: eBay turns it into an order'
        : dto.action === 'decline'
          ? 'Offer declined'
          : 'Counter-offer sent',
      (xml) => offerAnswerResult(xml, dto.offerId),
    );
    this.forget(storeId, 'offers');
    return out;
  }

  // ─── Feedback ───

  async feedback(user: User, storeId: string, query: FeedbackQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const page = query.page ?? 1;
    return this.read(
      `${storeId}:feedback:${query.rating ?? 'any'}:${page}`,
      query.refresh === 'yes',
      async () => {
        const xml = await this.ask(
          store,
          'GetFeedback',
          feedbackRequest({ page, rating: query.rating }),
        );
        const found = parseFeedback(xml);
        return {
          items: found.entries,
          summary: found.summary,
          total: found.total,
          pages: found.pages,
          page,
        };
      },
    );
  }

  async replyToFeedback(user: User, storeId: string, dto: ReplyToFeedbackDto) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    const out = await this.send(
      user,
      dto.organizationId,
      store,
      {
        subject: `feedback:${dto.feedbackId}`,
        action: 'reply_feedback',
        payload: {
          buyer: dto.buyer,
          itemId: dto.itemId ?? null,
          text: dto.text,
        },
      },
      'RespondToFeedback',
      replyToFeedbackRequest({ ...dto, text: dto.text.trim() }),
      'Reply posted under the feedback',
    );
    this.forget(storeId, 'feedback');
    return out;
  }

  /** Sales the store has not left feedback for yet. */
  async awaitingFeedback(user: User, storeId: string, query: DeskPageQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const page = query.page ?? 1;
    return this.read(
      `${storeId}:feedback-awaiting:${page}`,
      query.refresh === 'yes',
      async () => {
        const xml = await this.ask(
          store,
          'GetItemsAwaitingFeedback',
          awaitingFeedbackRequest(page),
        );
        const found = parseAwaitingFeedback(xml);
        return { items: found.items, pages: found.pages, page };
      },
    );
  }

  /** Positive feedback for up to 25 buyers; one refused sale does not stop the rest. */
  async leaveFeedback(user: User, storeId: string, dto: LeaveFeedbackDto) {
    const store = await this.actions.store(
      user,
      dto.organizationId,
      storeId,
      'operate',
    );
    const results: Array<{
      itemId: string;
      buyer: string;
      ok: boolean;
      result: string;
    }> = [];
    for (const sale of dto.sales) {
      try {
        const { result } = await this.send(
          user,
          dto.organizationId,
          store,
          {
            subject:
              `feedback:left:${sale.itemId}:${sale.transactionId ?? sale.orderLineItemId ?? sale.buyer}`.slice(
                0,
                120,
              ),
            action: 'leave_feedback',
            payload: { ...sale, text: dto.text },
          },
          'LeaveFeedback',
          leaveFeedbackRequest({ ...sale, text: dto.text.trim() }),
          'Feedback left',
        );
        results.push({
          itemId: sale.itemId,
          buyer: sale.buyer,
          ok: true,
          result,
        });
      } catch (err) {
        results.push({
          itemId: sale.itemId,
          buyer: sale.buyer,
          ok: false,
          result: (err as Error).message,
        });
      }
    }
    this.forget(storeId, 'feedback-awaiting');
    return {
      results,
      left: results.filter((r) => r.ok).length,
      refused: results.filter((r) => !r.ok).length,
    };
  }
}
