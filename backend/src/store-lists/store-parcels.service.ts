import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { EbayFulfillmentApiService } from '../channels/ebay/ebay-fulfillment-api.service.js';
import type { EbayFulfillment } from '../channels/ebay/ebay-api.types.js';
import { EbayTradingApiService } from '../channels/ebay/ebay-trading-api.service.js';
import {
  assertTradingOk,
  blocks,
  tag,
  xmlEscape,
} from '../channels/ebay/ebay-trading-desk.util.js';
import { SchedulerLeaderService } from '../common/scheduler/scheduler-leader.service.js';
import { EbayTradingQuotaService } from '../integrations/ebay/services/ebay-trading-quota.service.js';
import { DESK_READ_RESERVE } from './store-buyers.service.js';
import { storeScopeSql } from './store-vertical.scope.js';

/** eBay names no limit for the order numbers of one call; this many is safe. */
const ORDERS_PER_CALL = 20;
/** A parcel eBay never reports as delivered is given up on after this. */
const GIVE_UP = `interval '60 days'`;
const FASHION_STORES = `${storeScopeSql('fashion')}
  AND EXISTS (SELECT 1 FROM connected_ebay_accounts c WHERE c.primary_store_id = s.id AND c.connection_status = 'active')`;

export type ParcelFacts = {
  trackingNumber: string | null;
  carrier: string | null;
  shippedAt: Date | null;
};

const list = (values: Array<string | undefined>, max: number) => {
  // Whole entries only: half a tracking number is worse than one fewer.
  let out = '';
  for (const v of new Set(values.filter((x): x is string => Boolean(x)))) {
    const next = out ? `${out}, ${v}` : v;
    if (next.length > max) break;
    out = next;
  }
  return out || null;
};

/** One order can leave in several parcels; the last one completes it. */
export function parcelFacts(parcels: EbayFulfillment[]): ParcelFacts {
  const times = parcels
    .map((p) => Date.parse(p.shippedDate ?? ''))
    .filter((t) => !Number.isNaN(t));
  return {
    trackingNumber: list(
      parcels.map((p) => p.shipmentTrackingNumber),
      100,
    ),
    carrier: list(
      parcels.map((p) => p.shippingCarrierCode?.replace(/_/g, ' ')),
      50,
    ),
    shippedAt: times.length ? new Date(Math.max(...times)) : null,
  };
}

export function parcelOrdersRequest(orderNumbers: string[]): string {
  return [
    '  <DetailLevel>ReturnAll</DetailLevel>',
    '  <OrderIDArray>',
    ...orderNumbers.map((n) => `    <OrderID>${xmlEscape(n)}</OrderID>`),
    '  </OrderIDArray>',
    '  <OrderRole>Seller</OrderRole>',
    '  <OrderStatus>All</OrderStatus>',
  ].join('\n');
}

export type DeliveredOrder = {
  orderNumber: string;
  /** Set once every parcel of the order has arrived. */
  deliveredAt: Date | null;
  sales: Array<{ itemId: string; transactionId: string }>;
};

/** Reads only delivery times and sale numbers; the buyer's details are left out. */
export function parseDeliveredOrders(xml: string): DeliveredOrder[] {
  return blocks(xml, 'Order').flatMap((order) => {
    const orderNumber = tag(order, 'OrderID');
    if (!orderNumber) return [];
    const lines = blocks(order, 'Transaction');
    const times = (part: string) =>
      blocks(part, 'ActualDeliveryTime')
        .map((t) => Date.parse(t.trim()))
        .filter((t) => !Number.isNaN(t));
    const perLine = lines.map(times);
    const orderLevel = times(
      order.replace(/<TransactionArray>[\s\S]*?<\/TransactionArray>/, ''),
    );
    // eBay gives the time per line, for the whole order, or both.
    const all = perLine.some((t) => t.length)
      ? perLine.every((t) => t.length)
        ? perLine.flat()
        : []
      : orderLevel;
    return [
      {
        orderNumber,
        deliveredAt: all.length ? new Date(Math.max(...all)) : null,
        sales: lines.flatMap((line) => {
          const itemId = tag(line, 'ItemID');
          const transactionId = tag(line, 'TransactionID');
          return itemId && transactionId && /^\d{1,30}$/.test(transactionId)
            ? [{ itemId, transactionId }]
            : [];
        }),
      },
    ];
  });
}

/**
 * Keeps what eBay knows about the parcels of the Fashion stores' orders:
 * tracking number, carrier, when it was sent and when it arrived. The order
 * poll brings only the status. It never changes an order's internal status,
 * so nothing about stock moves. Rules: docs/product/auto-messages.md.
 */
@Injectable()
export class StoreParcelsService {
  private readonly logger = new Logger(StoreParcelsService.name);

  constructor(
    private readonly db: DataSource,
    private readonly fulfillment: EbayFulfillmentApiService,
    private readonly trading: EbayTradingApiService,
    private readonly quota: EbayTradingQuotaService,
    private readonly leader: SchedulerLeaderService,
  ) {}

  @Cron('*/2 * * * *', { name: 'store-parcels' })
  async scheduled(): Promise<void> {
    if (process.env.STORE_PARCELS === '0') return;
    await this.leader.runIfLeader('store-parcels', 10 * 60, async () => {
      await this.readShipments();
      await this.readDeliveries();
    });
  }

  /** Newly sent orders, one call each (Fulfillment API, not the Trading pool). */
  async readShipments(limit = 30): Promise<number> {
    const due = await this.db.query<
      Array<{ id: string; storeId: string; number: string }>
    >(
      `SELECT o.id, o.store_id AS "storeId", o.external_order_id AS number
         FROM orders o JOIN stores s ON s.id = o.store_id
        WHERE o.channel = 'ebay' AND o.channel_status = 'shipped' AND o.external_order_id IS NOT NULL
          AND o.ordered_at > now() - ${GIVE_UP} AND ${FASHION_STORES}
          AND (o.shipped_at IS NULL OR o.tracking_number IS NULL)
          -- A tracking number can be added later, so it is looked for again.
          AND (o.shipment_checked_at IS NULL
            OR (o.shipment_checked_at < now() - interval '6 hours' AND o.channel_updated_at > now() - interval '14 days'))
        ORDER BY o.shipment_checked_at NULLS FIRST, o.ordered_at DESC LIMIT $1`,
      [limit],
    );
    let read = 0;
    const down = new Set<string>();
    for (const order of due) {
      if (down.has(order.storeId)) continue;
      try {
        const f = parcelFacts(
          await this.fulfillment.getShippingFulfillments(
            order.storeId,
            order.number,
          ),
        );
        await this.db.query(
          `UPDATE orders SET shipment_checked_at = now(), shipped_at = COALESCE(shipped_at, $2),
                  tracking_number = COALESCE(tracking_number, $3), tracking_carrier = COALESCE(tracking_carrier, $4)
            WHERE id = $1`,
          [order.id, f.shippedAt, f.trackingNumber, f.carrier],
        );
        read++;
      } catch (err) {
        const status = (err as { response?: { status?: number } })?.response
          ?.status;
        // eBay has no such order: don't let it hold up the others.
        if (
          status &&
          status >= 400 &&
          status < 500 &&
          ![401, 403, 429].includes(status)
        )
          await this.db.query(
            `UPDATE orders SET shipment_checked_at = now() WHERE id = $1`,
            [order.id],
          );
        else down.add(order.storeId);
        this.logger.warn(
          `Parcel of order ${order.number} not read: ${(err as Error).message}`,
        );
      }
    }
    return read;
  }

  /** Sent orders that have not arrived: every 3 hours, after 30 days once a day. */
  async readDeliveries(): Promise<number> {
    const due = await this.db.query<
      Array<{ storeId: string; marketplaceId: string; numbers: string[] }>
    >(
      `SELECT s.id AS "storeId",
              COALESCE(NULLIF(s.ebay_marketplace_id, ''), s.config->>'marketplace', 'EBAY_US') AS "marketplaceId",
              array_agg(o.external_order_id ORDER BY o.delivery_checked_at NULLS FIRST, o.shipped_at) AS numbers
         FROM orders o JOIN stores s ON s.id = o.store_id
        WHERE o.channel = 'ebay' AND o.channel_status = 'shipped' AND o.external_order_id IS NOT NULL
          AND o.shipped_at > now() - ${GIVE_UP} AND o.delivered_at IS NULL AND ${FASHION_STORES}
          AND (o.delivery_checked_at IS NULL OR o.delivery_checked_at < now() -
            CASE WHEN o.shipped_at > now() - interval '30 days' THEN interval '3 hours' ELSE interval '24 hours' END)
        GROUP BY s.id`,
    );
    if (!due.length || !(await this.allowance())) return 0;
    let delivered = 0;
    for (const store of due)
      for (
        let i = 0;
        i < Math.min(store.numbers.length, 200);
        i += ORDERS_PER_CALL
      ) {
        const numbers = store.numbers.slice(i, i + ORDERS_PER_CALL);
        try {
          const found = parseDeliveredOrders(
            assertTradingOk(
              await this.trading.call(
                store.storeId,
                'GetOrders',
                parcelOrdersRequest(numbers),
                store.marketplaceId,
              ),
            ),
          );
          delivered += await this.saveDeliveries(store.storeId, numbers, found);
        } catch (err) {
          this.logger.warn(
            `Deliveries of store ${store.storeId} not read: ${(err as Error).message}`,
          );
          break;
        }
      }
    return delivered;
  }

  private async saveDeliveries(
    storeId: string,
    asked: string[],
    found: DeliveredOrder[],
  ): Promise<number> {
    const wanted = found.filter((f) => asked.includes(f.orderNumber));
    await this.db.transaction(async (tx) => {
      await tx.query(
        `UPDATE orders SET delivery_checked_at = now()
          WHERE store_id = $1 AND channel = 'ebay' AND external_order_id = ANY($2)`,
        [storeId, asked],
      );
      for (const f of wanted) {
        for (const sale of f.sales)
          await tx.query(
            `UPDATE order_items i SET transaction_id = $4 FROM orders o
              WHERE o.id = i.order_id AND o.store_id = $1 AND o.channel = 'ebay' AND o.external_order_id = $2
                AND i.external_listing_id = $3 AND i.transaction_id IS NULL`,
            [storeId, f.orderNumber, sale.itemId, sale.transactionId],
          );
        if (f.deliveredAt)
          await tx.query(
            `UPDATE orders SET delivered_at = $3
              WHERE store_id = $1 AND channel = 'ebay' AND external_order_id = $2 AND delivered_at IS NULL`,
            [storeId, f.orderNumber, f.deliveredAt],
          );
      }
    });
    return wanted.filter((f) => f.deliveredAt).length;
  }

  private async allowance(): Promise<boolean> {
    try {
      return (
        (await this.quota.getPublishCapacity()).remaining >= DESK_READ_RESERVE
      );
    } catch {
      return false; // Nothing is lost by asking again in two minutes.
    }
  }
}
