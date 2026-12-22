import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Store } from '../../channels/entities/store.entity.js';
import { Order } from '../../orders/entities/order.entity.js';
import { canTransition } from '../../orders/order-state-machine.js';
import { OrdersService } from '../../orders/orders.service.js';
import { CrossStoreSaleSyncService } from '../../orders/cross-store-sale-sync.service.js';
import { PARTSBAZAR360_ORDER_CHANNEL } from '../../orders/cross-store-sale-sync.util.js';
import { PartsbazarOrderDto } from './partsbazar-orders.dto.js';

const money = (n: number) => n.toFixed(2);

/**
 * Orders sold on PartsBazar360. Each is saved as an Omni Core order, takes its
 * quantity off the shared PIM stock (PimSaleStockService, on `order.new`) and
 * ends or lowers the part on every eBay store (CrossStoreSaleSyncService).
 */
@Injectable()
export class PartsbazarOrdersService {
  constructor(
    @InjectRepository(Order) private readonly orders: Repository<Order>,
    @InjectRepository(Store) private readonly stores: Repository<Store>,
    private readonly ordersService: OrdersService,
    private readonly saleSync: CrossStoreSaleSyncService,
  ) {}

  async receive(dto: PartsbazarOrderDto) {
    let order = await this.find(dto.orderId);
    const idempotent = !!order;
    order ??= await this.import(dto);

    // Queued here, not by the order.new listener, because that one only logs a
    // failure. An error here reaches PartsBazar360, which sends the order
    // again; the job id makes the repeat harmless.
    if (order.status !== 'cancelled' && (await this.saleSync.enabled()))
      await this.saleSync.enqueue(order.id, 0);
    return { internalId: order.id, idempotent };
  }

  async cancel(orderId: string) {
    const order = await this.require(orderId);
    if (order.status !== 'cancelled') {
      if (!canTransition(order.status, 'cancelled'))
        throw new ConflictException(
          `Order is ${order.status} and can no longer be cancelled`,
        );
      await this.ordersService.transitionStatus(
        order.id,
        'cancelled',
        'Cancelled on PartsBazar360',
      );
    }
    return { internalId: order.id, status: 'cancelled' };
  }

  async status(orderId: string) {
    const order = await this.require(orderId);
    return {
      internalId: order.id,
      status: order.status,
      trackingNumber: order.trackingNumber,
      trackingCarrier: order.trackingCarrier,
    };
  }

  private find(orderId: string) {
    return this.orders.findOne({
      where: {
        channel: PARTSBAZAR360_ORDER_CHANNEL,
        externalOrderId: orderId,
      },
    });
  }

  private async require(orderId: string): Promise<Order> {
    const order = await this.find(orderId);
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  private async import(dto: PartsbazarOrderDto): Promise<Order> {
    const store = dto.sellerId
      ? await this.stores.findOne({
          where: {
            channel: PARTSBAZAR360_ORDER_CHANNEL,
            externalStoreId: dto.sellerId,
          },
        })
      : null;
    try {
      return await this.ordersService.importOrder({
        channel: PARTSBAZAR360_ORDER_CHANNEL,
        connectionId: store?.connectionId ?? undefined,
        storeId: store?.id,
        externalOrderId: dto.orderId,
        buyer: { name: dto.shipTo.fullName },
        shipping: {
          ...(dto.shipTo.fullName && { name: dto.shipTo.fullName }),
          ...(dto.shipTo.addressLine1 && { address1: dto.shipTo.addressLine1 }),
          ...(dto.shipTo.addressLine2 && { address2: dto.shipTo.addressLine2 }),
          ...(dto.shipTo.city && { city: dto.shipTo.city }),
          ...(dto.shipTo.stateOrProvince && {
            state: dto.shipTo.stateOrProvince,
          }),
          ...(dto.shipTo.postalCode && { zip: dto.shipTo.postalCode }),
          ...(dto.shipTo.countryCode && {
            country: dto.shipTo.countryCode.toUpperCase(),
          }),
        },
        financials: {
          subtotal: money(dto.totals.items),
          shippingCost: money(dto.totals.shipping),
          tax: money(dto.totals.tax),
          total: money(dto.totals.total),
          currency: dto.currency,
        },
        items: dto.items.map((item) => ({
          externalItemId: item.lineItemId,
          // externalListingId stays empty: it names the eBay listing that sold,
          // which the sale sync leaves alone. Here every eBay copy must go.
          sku: item.sku?.trim() || undefined,
          title: item.title || item.sku || 'PartsBazar360 item',
          quantity: item.quantity,
          unitPrice: money(item.unitPrice),
        })),
        orderedAt: new Date(dto.paidAt),
        channelStatusDetail: {
          orderNumber: dto.orderNumber ?? null,
          paymentMethod: dto.paymentMethod ?? null,
          phone: dto.shipTo.phone ?? null,
        },
      });
    } catch (err) {
      // Two sends at once: the other one saved it first.
      const code = err as { code?: string; driverError?: { code?: string } };
      if ((code.code ?? code.driverError?.code) !== '23505') throw err;
      const existing = await this.find(dto.orderId);
      if (!existing) throw err;
      return existing;
    }
  }
}
