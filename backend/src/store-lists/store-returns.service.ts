import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { User } from '../auth/entities/user.entity.js';
import {
  EbayPostOrderApiService,
  type EbayCancellation,
  type EbayHistory,
  type EbayReturnDetail,
  type EbayReturnSummary,
  type PostOrderAmount,
} from '../channels/ebay/ebay-post-order-api.service.js';
import {
  reading,
  StoreOrderActionsService,
} from './store-order-actions.service.js';
import type {
  AnswerReturnDto,
  RefundPartDto,
  ReturnAction,
  ReturnKind,
  StoreReturnsQueryDto,
} from './store-orders.dto.js';
import {
  cents,
  cleanTracking,
  sentAt,
  StoreOrdersService,
} from './store-orders.service.js';

/** How far back the page looks. eBay keeps 18 months. */
const DAYS_BACK = 180;
const CACHE_MS = 60_000;

export type ReturnRow = {
  kind: ReturnKind;
  id: string;
  /** eBay's order number; "item not received" requests and cases don't have it. */
  orderId: string | null;
  itemId: string | null;
  title: string | null;
  sku: string | null;
  imageUrl: string | null;
  buyer: string | null;
  reason: string | null;
  comment: string | null;
  state: string | null;
  amount: PostOrderAmount | null;
  createdAt: string | null;
  respondBy: string | null;
  open: boolean;
  /** The buyer or eBay is waiting for the seller. */
  needsReply: boolean;
};
type Found = Omit<ReturnRow, 'title' | 'sku' | 'imageUrl'> & {
  title?: string | null;
};
type Listing = { rows: ReturnRow[]; problems: string[]; readAt: string };

const CLOSED = ['CLOSED', 'CS_CLOSED', 'CLOSED_WITH_ESCALATION'];
const isOpen = (state: string | null | undefined) =>
  !!state && !CLOSED.includes(state);
const text = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : null;

/** eBay's option for each answer the page offers on a return. */
const RETURN_OPTION: Partial<Record<ReturnAction, string[]>> = {
  approve: ['SELLER_APPROVE_REQUEST'],
  decline: ['SELLER_DECLINE_REQUEST'],
  partial_refund: ['SELLER_OFFER_PARTIAL_REFUND'],
  refund: ['SELLER_ISSUE_REFUND', 'SELLER_RETRY_REFUND'],
  received: ['SELLER_MARK_AS_RECEIVED'],
};

/** What can be done with a return now, according to eBay. */
export function returnActions(s: EbayReturnSummary): ReturnAction[] {
  if (!isOpen(s.state)) return [];
  const offered = new Set(
    (s.sellerAvailableOptions ?? []).map((o) => o.actionType),
  );
  const allowed = (Object.keys(RETURN_OPTION) as ReturnAction[]).filter((a) =>
    RETURN_OPTION[a]!.some((o) => offered.has(o)),
  );
  // eBay doesn't list messages among the options, but takes them while open.
  return [...allowed, 'message'];
}

const cancellationNeedsReply = (c: EbayCancellation) =>
  c.requestorType === 'BUYER' &&
  c.cancelState === 'APPROVAL_PENDING' &&
  c.cancelStatus !== 'CANCEL_REJECTED';

const inquiryNeedsReply = (status: string | null | undefined) =>
  status === 'OPEN' || status === 'WAITING_SELLER_RESPONSE';

/** The refund eBay expects, part by part. */
export function refundParts(d: EbayReturnDetail) {
  return (
    d.detail?.refundInfo?.estimatedRefundDetail?.itemizedRefundDetails ?? []
  ).map((r) => ({
    type: r.refundFeeType,
    amount: r.estimatedAmount.value,
    currency: r.estimatedAmount.currency,
    editable: r.amountEditable === true,
  }));
}

/** Checks the amounts typed on the page against the parts eBay lists. */
export function checkRefund(
  expected: ReturnType<typeof refundParts>,
  asked: RefundPartDto[] | undefined,
): Array<{ type: string; amount: PostOrderAmount }> {
  if (!expected.length)
    throw new BadRequestException(
      'eBay gave no refund amounts for this return. Refund it on eBay.',
    );
  if (!asked?.length)
    throw new BadRequestException('Enter the amounts to refund.');
  if (
    asked.length !== expected.length ||
    new Set(asked.map((a) => a.type)).size !== asked.length
  )
    throw new BadRequestException(
      'The refund changed on eBay since you opened this return. Open it again.',
    );
  const parts = expected.map((e) => {
    const typed = asked.find((a) => a.type === e.type);
    if (!typed)
      throw new BadRequestException(
        'The refund changed on eBay since you opened this return. Open it again.',
      );
    const amount = cents(typed.amount);
    if (amount > e.amount + 0.004 || (!e.editable && amount !== e.amount))
      throw new BadRequestException(
        e.editable
          ? `At most ${e.amount.toFixed(2)} ${e.currency} can be refunded for one of the parts.`
          : 'eBay does not allow one of these amounts to be changed.',
      );
    return { type: e.type, amount: { value: amount, currency: e.currency } };
  });
  const paid = parts.filter((x) => x.amount.value > 0);
  if (!paid.length)
    throw new BadRequestException('The refund must be more than zero.');
  return paid;
}

/**
 * Returns, cancellation requests, "item not received" requests and cases of
 * one store, read from eBay when the page is opened. Nothing is stored except
 * the answers given (store_order_actions). Cases are shown but not answered
 * here: eBay's API has no refund or reply for them.
 */
@Injectable()
export class StoreReturnsService {
  private readonly logger = new Logger(StoreReturnsService.name);
  private readonly cache = new Map<
    string,
    { at: number; listing: Promise<Listing> }
  >();

  constructor(
    private readonly db: DataSource,
    private readonly actions: StoreOrderActionsService,
    private readonly orders: StoreOrdersService,
    private readonly ebay: EbayPostOrderApiService,
  ) {}

  // ─── Reading ───

  async list(user: User, storeId: string, query: StoreReturnsQueryDto) {
    const store = await this.actions.store(
      user,
      query.organizationId,
      storeId,
      'view',
    );
    const last = this.cache.get(storeId);
    const fresh = last && Date.now() - last.at < CACHE_MS;
    const listing =
      fresh && query.refresh !== 'yes'
        ? last.listing
        : this.read(storeId, store.marketplaceId);
    if (listing !== last?.listing) {
      this.cache.set(storeId, { at: Date.now(), listing });
      listing.catch(() => this.cache.delete(storeId));
    }
    const { rows, problems, readAt } = await listing;
    return {
      items: rows,
      counts: {
        needsReply: rows.filter((r) => r.needsReply).length,
        open: rows.filter((r) => r.open).length,
        all: rows.length,
      },
      problems,
      readAt,
      daysBack: DAYS_BACK,
    };
  }

  private async read(storeId: string, site: string): Promise<Listing> {
    const since = new Date(Date.now() - DAYS_BACK * 24 * 3600_000);
    const problems: string[] = [];
    // One kind that can't be read must not hide the others.
    const part = async (what: string, load: () => Promise<Found[]>) => {
      try {
        const rows = await load();
        if (rows.length >= 200)
          problems.push(`Only the first 200 ${what} are shown.`);
        return rows;
      } catch (err) {
        this.logger.warn(
          `${what} of store ${storeId} not read: ${(err as Error).message}`,
        );
        problems.push(`eBay did not return the ${what}. Try again.`);
        return null;
      }
    };
    const parts = await Promise.all([
      part('returns', () => this.returns(storeId, site, since)),
      part('cancellations', async () =>
        (
          (await this.ebay.cancellations(storeId, site, since)).cancellations ??
          []
        ).map((c) => this.cancellationRow(c)),
      ),
      part('"item not received" requests', async () =>
        ((await this.ebay.inquiries(storeId, site, since)).members ?? []).map(
          (i): Found => ({
            kind: 'not_received',
            id: String(i.inquiryId),
            orderId: null,
            itemId: text(i.itemId),
            buyer: i.buyer ?? null,
            reason: null,
            comment: null,
            state: i.inquiryStatusEnum ?? null,
            amount: i.claimAmount ?? null,
            createdAt: i.creationDate?.value ?? null,
            respondBy: i.respondByDate?.value ?? null,
            open: isOpen(i.inquiryStatusEnum),
            needsReply: inquiryNeedsReply(i.inquiryStatusEnum),
          }),
        ),
      ),
      part('cases', async () =>
        ((await this.ebay.cases(storeId, site, since)).members ?? []).map(
          (c): Found => ({
            kind: 'case',
            id: String(c.caseId),
            orderId: null,
            itemId: text(c.itemId),
            buyer: c.buyer ?? null,
            reason: null,
            comment: null,
            state: c.caseStatusEnum ?? null,
            amount: c.claimAmount ?? null,
            createdAt: c.creationDate?.value ?? null,
            respondBy: c.respondByDate?.value ?? null,
            open: isOpen(c.caseStatusEnum),
            needsReply: false,
          }),
        ),
      ),
    ]);
    if (parts.every((x) => x === null))
      throw new BadRequestException(
        'eBay could not be reached. Try again in a minute.',
      );
    const rows = await this.withItems(
      storeId,
      await this.withOrderNumbers(
        storeId,
        parts.flatMap((x) => x ?? []),
      ),
    );
    const time = (v: string | null) => (v ? Date.parse(v) : Infinity);
    rows.sort(
      (a, b) =>
        Number(b.needsReply) - Number(a.needsReply) ||
        Number(b.open) - Number(a.open) ||
        (a.open ? time(a.respondBy) - time(b.respondBy) || 0 : 0) ||
        (b.createdAt ?? '').localeCompare(a.createdAt ?? ''),
    );
    return { rows, problems, readAt: new Date().toISOString() };
  }

  private async returns(storeId: string, site: string, since: Date) {
    const all = await this.ebay.returns(storeId, site, since);
    // Every open return carries a "seller response due" date, also while the
    // buyer has to act. Only eBay's own filter says which ones wait for us.
    const waiting = new Set<string>();
    for (const state of ['SELLER_ACTION_DUE', 'SELLER_ACTION_OVERDUE'])
      if (all.countSummary?.some((c) => c.type === state && c.count > 0))
        for (const r of (await this.ebay.returns(storeId, site, since, state))
          .members ?? [])
          waiting.add(r.returnId);
    return (all.members ?? []).map((r) =>
      this.returnRow(r, waiting.has(r.returnId)),
    );
  }

  private returnRow(r: EbayReturnSummary, waiting: boolean): Found {
    const open = isOpen(r.state);
    return {
      kind: 'return',
      id: r.returnId,
      orderId: r.orderId ?? null,
      itemId: r.creationInfo?.item?.itemId ?? null,
      buyer: r.buyerLoginName ?? null,
      reason: r.creationInfo?.reason ?? null,
      comment: r.creationInfo?.comments?.content ?? null,
      state: r.state ?? null,
      amount:
        r.sellerTotalRefund?.actualRefundAmount ??
        r.sellerTotalRefund?.estimatedRefundAmount ??
        null,
      createdAt: r.creationInfo?.creationDate?.value ?? null,
      respondBy: open
        ? (r.sellerResponseDue?.respondByDate?.value ?? null)
        : null,
      open,
      needsReply: open && waiting,
    };
  }

  private cancellationRow(c: EbayCancellation): Found {
    return {
      kind: 'cancellation',
      id: c.cancelId,
      orderId: c.legacyOrderId ?? null,
      itemId: c.lineItems?.[0]?.itemId ?? null,
      title: c.lineItems?.[0]?.itemTitle ?? null,
      buyer: null,
      reason: c.cancelReason ?? null,
      comment: null,
      state:
        c.cancelState === 'CLOSED'
          ? (c.cancelStatus ?? 'CLOSED')
          : (c.cancelState ?? null),
      amount: c.requestRefundAmount ?? null,
      createdAt: c.cancelRequestDate?.value ?? null,
      respondBy: cancellationNeedsReply(c)
        ? (c.sellerResponseDueDate?.value ?? null)
        : null,
      open: isOpen(c.cancelState),
      needsReply: cancellationNeedsReply(c),
    };
  }

  /**
   * eBay names some cancellations by item and transaction number
   * (306917148764-10086900191106) instead of the order number. Finds the order
   * that item belongs to; when several could be meant, eBay's name is kept.
   */
  private async withOrderNumbers(
    storeId: string,
    rows: Found[],
  ): Promise<Found[]> {
    const other = rows.flatMap((r) =>
      r.kind === 'cancellation' && /^\d+-\d+$/.test(r.orderId ?? '')
        ? [r.orderId!.split('-')[0]]
        : [],
    );
    if (!other.length) return rows;
    const found = await this.db.query<
      Array<{ item: string; id: string; asked: boolean }>
    >(
      `SELECT DISTINCT i.external_listing_id AS item, o.external_order_id AS id,
              o.channel_status = 'cancel_requested' AS asked
         FROM order_items i JOIN orders o ON o.id = i.order_id
        WHERE o.store_id = $1 AND o.channel = 'ebay' AND i.external_listing_id = ANY($2::text[])`,
      [storeId, [...new Set(other)]],
    );
    return rows.map((r) => {
      const item = r.orderId?.split('-')[0];
      if (r.kind !== 'cancellation' || !item || !other.includes(item)) return r;
      const all = found.filter((f) => f.item === item);
      const asked = all.filter((f) => f.asked);
      const match =
        r.open && asked.length === 1
          ? asked[0]
          : all.length === 1
            ? all[0]
            : null;
      return match ? { ...r, orderId: match.id } : r;
    });
  }

  /** Adds the title, SKU, photo and buyer from the store's orders and listings. */
  private async withItems(
    storeId: string,
    rows: Found[],
  ): Promise<ReturnRow[]> {
    const items = [...new Set(rows.flatMap((r) => r.itemId ?? []))];
    const orderIds = [...new Set(rows.flatMap((r) => r.orderId ?? []))];
    const [listings, buyers] = await Promise.all([
      this.db.query<
        Array<{
          item: string;
          title: string | null;
          sku: string | null;
          image: string | null;
        }>
      >(
        `SELECT x.item, COALESCE(l.title, i.title) AS title, COALESCE(l.sku, i.sku) AS sku, l.image
           FROM unnest($2::text[]) AS x(item)
           LEFT JOIN LATERAL (SELECT title, sku, CASE WHEN jsonb_typeof(image_urls) = 'array' THEN image_urls->>0 END AS image
                                FROM ebay_published_listings WHERE store_id = $1 AND ebay_item_id = x.item LIMIT 1) l ON true
           LEFT JOIN LATERAL (SELECT oi.title, oi.sku FROM order_items oi JOIN orders o ON o.id = oi.order_id
                               WHERE oi.external_listing_id = x.item AND o.store_id = $1 LIMIT 1) i ON true`,
        [storeId, items],
      ),
      this.db.query<Array<{ id: string; buyer: string | null }>>(
        `SELECT external_order_id AS id, buyer_username AS buyer FROM orders
          WHERE store_id = $1 AND channel = 'ebay' AND external_order_id = ANY($2::text[])`,
        [storeId, orderIds],
      ),
    ]);
    const byItem = new Map(listings.map((l) => [l.item, l]));
    const byOrder = new Map(buyers.map((b) => [b.id, b.buyer]));
    return rows.map((r) => {
      const l = r.itemId ? byItem.get(r.itemId) : undefined;
      return {
        ...r,
        title: r.title ?? l?.title ?? null,
        sku: l?.sku ?? null,
        imageUrl: l?.image ?? null,
        buyer: r.buyer ?? (r.orderId ? (byOrder.get(r.orderId) ?? null) : null),
      };
    });
  }

  /** One return or request, with its history and what can be done now. */
  async details(
    user: User,
    org: string,
    storeId: string,
    kind: ReturnKind,
    id: string,
  ) {
    const store = await this.actions.store(user, org, storeId, 'view');
    const read = await reading(
      this.readOne(storeId, store.marketplaceId, kind, id),
    );
    const [[row], log] = await Promise.all([
      this.withItems(storeId, [read.row]),
      this.actions.log(storeId, `${kind}:${id}`, read.row.orderId),
    ]);
    const { title, tracking, refund, photoCount, history } = read;
    return {
      ...row,
      title: row.title ?? title,
      tracking,
      refund,
      photoCount,
      actions: read.actions,
      history,
      log,
    };
  }

  private async readOne(
    storeId: string,
    site: string,
    kind: ReturnKind,
    id: string,
  ) {
    const history = (h?: EbayHistory) =>
      (h ?? []).map((x) => ({
        at: x.date?.value ?? null,
        by: x.actor ?? null,
        what: x.action ?? null,
        note: x.description ?? null,
      }));
    const none = {
      title: null as string | null,
      tracking: null as {
        carrier: string | null;
        number: string | null;
        state: string | null;
      } | null,
      refund: [] as ReturnType<typeof refundParts>,
      photoCount: 0,
      actions: [] as ReturnAction[],
      history: [] as ReturnType<typeof history>,
    };
    if (kind === 'return') {
      const d = await this.ebay.getReturn(storeId, site, id);
      const t = d.detail?.returnShipmentInfo?.shipmentTracking;
      return {
        ...none,
        row: this.returnRow(d.summary, false),
        title: d.detail?.itemDetail?.itemTitle ?? null,
        tracking: t?.trackingNumber
          ? {
              carrier: t.carrierName ?? t.carrierUsed ?? null,
              number: t.trackingNumber,
              state: t.deliveryStatus ?? null,
            }
          : null,
        refund: refundParts(d),
        photoCount: d.detail?.files?.length ?? 0,
        actions: returnActions(d.summary),
        history: (d.detail?.responseHistory ?? []).map((h) => ({
          at: h.creationDate?.value ?? null,
          by: h.author ?? null,
          what: h.activity ?? null,
          note: h.notes ?? null,
        })),
      };
    }
    if (kind === 'cancellation') {
      const c = await this.ebay.getCancellation(storeId, site, id);
      const [row] = await this.withOrderNumbers(storeId, [
        this.cancellationRow(c),
      ]);
      return {
        ...none,
        row,
        actions: cancellationNeedsReply(c)
          ? (['approve', 'decline'] as ReturnAction[])
          : [],
      };
    }
    const base = {
      kind,
      id,
      orderId: null,
      reason: null,
      comment: null,
      needsReply: false,
    };
    if (kind === 'not_received') {
      const i = await this.ebay.getInquiry(storeId, site, id);
      const t = i.inquiryHistoryDetails?.shipmentTrackingDetails;
      const open = isOpen(i.status);
      return {
        ...none,
        row: {
          ...base,
          itemId: i.itemId ?? null,
          buyer: i.buyer ?? null,
          state: i.status ?? null,
          amount: i.claimAmount ?? null,
          createdAt: i.inquiryDetails?.creationDate?.value ?? null,
          respondBy: open ? (i.sellerMakeItRightByDate?.value ?? null) : null,
          open,
          needsReply: inquiryNeedsReply(i.status),
        } satisfies Found,
        title: i.itemDetails?.itemTitle ?? null,
        tracking: t?.trackingNumber
          ? {
              carrier: t.carrier ?? null,
              number: t.trackingNumber,
              state: t.currentStatus ?? null,
            }
          : null,
        actions: open
          ? (['tracking', 'refund', 'message'] as ReturnAction[])
          : [],
        history: history(i.inquiryHistoryDetails?.history),
      };
    }
    const c = await this.ebay.getCase(storeId, site, id);
    return {
      ...none,
      row: {
        ...base,
        itemId: c.itemId ?? null,
        buyer: c.buyer ?? null,
        reason: c.caseType ?? null,
        state: c.status ?? null,
        amount: c.claimAmount ?? null,
        createdAt: c.creationDate?.value ?? null,
        respondBy: null,
        open: isOpen(c.status),
      } satisfies Found,
      history: history(c.caseHistoryDetails?.history),
    };
  }

  /** The buyer's photos of a return, small, with a link to eBay's full size. */
  async photos(user: User, org: string, storeId: string, id: string) {
    const store = await this.actions.store(user, org, storeId, 'view');
    const { files = [] } = await reading(
      this.ebay.returnFiles(storeId, store.marketplaceId, id),
    );
    return {
      photos: files
        .filter((f) => f.resizedFileData)
        .slice(0, 20)
        .map((f) => ({
          id: f.fileId,
          by: f.submitter ?? null,
          image: `data:image/${f.fileFormat?.toUpperCase() === 'PNG' ? 'png' : 'jpeg'};base64,${f.resizedFileData}`,
          url: f.secureUrl?.startsWith('https://') ? f.secureUrl : null,
        })),
    };
  }

  // ─── Answering ───

  async answer(
    user: User,
    storeId: string,
    kind: ReturnKind,
    id: string,
    dto: AnswerReturnDto,
  ) {
    const org = dto.organizationId;
    const store = await this.actions.store(user, org, storeId, 'operate');
    const site = store.marketplaceId;
    const message = dto.message?.trim() || undefined;
    const pays =
      dto.action === 'refund' ||
      dto.action === 'partial_refund' ||
      (kind === 'cancellation' && dto.action === 'approve');
    if (pays) await this.actions.assertMayRefund(user);
    if (dto.action === 'message' && !message)
      throw new BadRequestException('Write the message first.');
    if (dto.action === 'decline' && kind === 'return' && !message)
      throw new BadRequestException('Tell the buyer why you decline.');

    // eBay decides what is possible now, not what the page showed earlier.
    const now = await reading(this.readOne(storeId, site, kind, id));
    if (!now.actions.includes(dto.action))
      throw new BadRequestException(
        'eBay no longer allows this here. Open it again to see where it stands.',
      );
    const orderId = now.row.orderId;
    const subject = `${kind}:${id}`;
    if (pays)
      await this.actions.assertNoRecentRefund(storeId, subject, orderId);

    const send = this.request(storeId, site, kind, id, dto, message, now);
    const out = await this.actions.run(
      user,
      org,
      storeId,
      {
        subject,
        externalOrderId: orderId,
        action: send.name,
        payload: {
          message,
          amount: dto.amount,
          parts: dto.parts,
          carrier: dto.carrier,
          tracking: cleanTracking(dto.trackingNumber) || undefined,
        },
      },
      send.work,
    );
    this.cache.delete(storeId);
    return out;
  }

  /** Checks the answer and returns the call that sends it. */
  private request(
    storeId: string,
    site: string,
    kind: ReturnKind,
    id: string,
    dto: AnswerReturnDto,
    message: string | undefined,
    now: Awaited<ReturnType<StoreReturnsService['readOne']>>,
  ): { name: string; work: () => Promise<string> } {
    const tracking = cleanTracking(dto.trackingNumber);
    const comments = message ? { comments: { content: message } } : {};
    const paid = (status?: string) => {
      if (status === 'FAILED')
        throw new BadRequestException('eBay could not carry out the refund.');
    };

    if (dto.action === 'message') {
      const type = kind === 'return' ? 'return' : 'inquiry';
      return {
        name: 'message',
        work: async () => {
          await this.ebay.sendMessage(storeId, site, type, id, message!);
          return `Message sent: ${message}`;
        },
      };
    }

    if (kind === 'cancellation') {
      if (dto.action === 'approve')
        return {
          name: 'approve_cancellation',
          work: async () => {
            await this.ebay.approveCancellation(storeId, site, id);
            if (now.row.orderId)
              await this.orders.recordCancelled(
                storeId,
                now.row.orderId,
                'Cancelled at the buyer’s request',
              );
            return 'Cancellation accepted. eBay refunds the buyer.';
          },
        };
      const at = tracking || dto.shippedDate ? sentAt(dto.shippedDate) : null;
      return {
        name: 'reject_cancellation',
        work: async () => {
          await this.ebay.rejectCancellation(storeId, site, id, {
            trackingNumber: tracking || undefined,
            date: at?.toISOString(),
          });
          return `Cancellation declined${tracking ? `, sent with ${tracking}` : ''}`;
        },
      };
    }

    if (kind === 'not_received') {
      if (dto.action === 'refund')
        return {
          name: 'refund_inquiry',
          work: async () => {
            const out = await this.ebay.refundInquiry(
              storeId,
              site,
              id,
              message,
            );
            paid(out.refundResult?.refundStatus);
            return 'Refunded in full';
          },
        };
      const carrier = dto.carrier?.trim();
      if (!carrier || !tracking)
        throw new BadRequestException(
          'Enter the carrier and the tracking number.',
        );
      const date = sentAt(dto.shippedDate).toISOString();
      return {
        name: 'tracking',
        work: async () => {
          await this.ebay.inquiryTracking(storeId, site, id, {
            carrier,
            trackingNumber: tracking,
            date,
            message,
          });
          return `Tracking sent: ${carrier} ${tracking}`;
        },
      };
    }

    switch (dto.action) {
      case 'approve':
        return {
          name: 'approve_return',
          work: async () => {
            await this.ebay.decideReturn(storeId, site, id, {
              decision: 'APPROVE',
              ...comments,
            });
            return 'Return accepted';
          },
        };
      case 'decline':
        return {
          name: 'decline_return',
          work: async () => {
            await this.ebay.decideReturn(storeId, site, id, {
              decision: 'DECLINE',
              ...comments,
            });
            return `Return declined: ${message}`;
          },
        };
      case 'received':
        return {
          name: 'received',
          work: async () => {
            await this.ebay.returnReceived(storeId, site, id);
            return 'Marked as received';
          },
        };
      case 'partial_refund': {
        const limit = now.refund.reduce((n, r) => n + r.amount, 0);
        const currency = now.refund[0]?.currency ?? now.row.amount?.currency;
        if (!dto.amount || !currency)
          throw new BadRequestException('Enter the amount to offer.');
        if (limit && dto.amount >= limit)
          throw new BadRequestException(
            `A partial refund must be less than ${limit.toFixed(2)} ${currency}.`,
          );
        const value = cents(dto.amount);
        return {
          name: 'partial_refund',
          work: async () => {
            await this.ebay.decideReturn(storeId, site, id, {
              decision: 'OFFER_PARTIAL_REFUND',
              partialRefundAmount: { value, currency },
              ...comments,
            });
            return `Offered ${value.toFixed(2)} ${currency} back`;
          },
        };
      }
      default: {
        const parts = checkRefund(now.refund, dto.parts);
        const total = cents(parts.reduce((n, x) => n + x.amount.value, 0));
        return {
          name: 'refund_return',
          work: async () => {
            const out = await this.ebay.refundReturn(
              storeId,
              site,
              id,
              parts,
              message,
            );
            paid(out.refundStatus);
            return `Refunded ${total.toFixed(2)} ${parts[0].amount.currency}`;
          },
        };
      }
    }
  }
}
