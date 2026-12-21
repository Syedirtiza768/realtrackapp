import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Order } from './entities/order.entity.js';
import { OrderItem } from './entities/order-item.entity.js';
import {
  canTransition,
  getValidTransitions,
  ALL_ORDER_STATUSES,
} from './order-state-machine.js';
import type {
  OrdersQueryDto,
  UpdateShippingDto,
  RefundDto,
} from './dto/orders.dto.js';

/**
 * Which orders a caller may read. `storeIds` undefined = all orders; a list =
 * only orders of those stores (orders with no store are excluded).
 */
export interface OrderReadScope {
  storeIds?: string[];
}

export function orderInScope(
  order: Pick<Order, 'storeId'>,
  scope?: OrderReadScope,
): boolean {
  if (!scope || scope.storeIds === undefined) return true;
  return !!order.storeId && scope.storeIds.includes(order.storeId);
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    @InjectRepository(Order)
    private readonly orderRepo: Repository<Order>,
    @InjectRepository(OrderItem)
    private readonly itemRepo: Repository<OrderItem>,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Queries ───

  /**
   * Store scope for read queries. `storeIds` undefined means every order
   * (users with access to all stores). A list limits results to orders of
   * those stores; orders without a store are then hidden, because nothing
   * ties them to a store the user may see. An empty list matches nothing.
   */
  private applyStoreScope(
    qb: SelectQueryBuilder<Order>,
    scope?: OrderReadScope,
  ): void {
    if (!scope || scope.storeIds === undefined) return;
    if (scope.storeIds.length === 0) {
      qb.andWhere('1 = 0');
      return;
    }
    qb.andWhere('o.store_id IN (:...scopeStoreIds)', {
      scopeStoreIds: scope.storeIds,
    });
  }

  async findAll(
    dto: OrdersQueryDto,
    scope?: OrderReadScope,
  ): Promise<{ orders: Order[]; total: number }> {
    const qb = this.orderRepo
      .createQueryBuilder('o')
      .leftJoinAndSelect('o.connection', 'conn');
    this.applyStoreScope(qb, scope);

    if (dto.status) {
      qb.andWhere('o.status = :status', { status: dto.status });
    }
    if (dto.channel) {
      qb.andWhere('o.channel = :channel', { channel: dto.channel });
    }
    if (dto.storeId) {
      qb.andWhere('o.store_id = :storeId', { storeId: dto.storeId });
    }
    if (dto.since) {
      qb.andWhere('o.ordered_at >= :since', { since: new Date(dto.since) });
    }
    if (dto.until) {
      qb.andWhere('o.ordered_at <= :until', { until: new Date(dto.until) });
    }
    if (dto.search) {
      qb.andWhere(
        '(o.buyer_email ILIKE :search OR o.buyer_name ILIKE :search OR o.external_order_id ILIKE :search)',
        { search: `%${dto.search}%` },
      );
    }

    qb.orderBy('o.ordered_at', 'DESC')
      .take(dto.limit ?? 50)
      .skip(dto.offset ?? 0);

    const [orders, total] = await qb.getManyAndCount();
    return { orders, total };
  }

  async findOne(
    id: string,
    scope?: OrderReadScope,
  ): Promise<{ order: Order; items: OrderItem[] }> {
    const order = await this.orderRepo.findOne({
      where: { id },
      relations: ['connection'],
    });
    // An order outside the caller's stores answers exactly like a missing one.
    if (!order || !orderInScope(order, scope)) {
      throw new NotFoundException(`Order ${id} not found`);
    }

    const items = await this.itemRepo.find({
      where: { orderId: id },
      order: { createdAt: 'ASC' },
    });

    return { order, items };
  }

  async getStats(scope?: OrderReadScope): Promise<Record<string, number>> {
    const qb = this.orderRepo
      .createQueryBuilder('o')
      .select('o.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .groupBy('o.status');
    this.applyStoreScope(qb, scope);
    const result = await qb.getRawMany();

    const stats: Record<string, number> = {};
    for (const s of ALL_ORDER_STATUSES) stats[s] = 0;
    for (const row of result) stats[row.status] = parseInt(row.count, 10);
    return stats;
  }

  // ─── State transitions ───

  async transitionStatus(
    id: string,
    newStatus: string,
    reason?: string,
  ): Promise<Order> {
    const order = await this.orderRepo.findOneBy({ id });
    if (!order) throw new NotFoundException(`Order ${id} not found`);

    this.assertLifecycleOwner(order);

    if (!canTransition(order.status, newStatus)) {
      throw new BadRequestException(
        `Cannot transition from '${order.status}' to '${newStatus}'. ` +
          `Valid transitions: ${getValidTransitions(order.status).join(', ') || 'none (terminal state)'}`,
      );
    }

    const oldStatus = order.status;
    order.status = newStatus;

    // Apply side effects
    switch (newStatus) {
      case 'shipped':
        order.shippedAt = order.shippedAt ?? new Date();
        break;
      case 'delivered':
        order.deliveredAt = new Date();
        break;
      case 'cancelled':
        order.cancelledAt = new Date();
        break;
      case 'refunded':
        order.refundedAt = new Date();
        break;
    }

    await this.orderRepo.save(order);
    this.logger.log(
      `Order ${id}: ${oldStatus} → ${newStatus}${reason ? ` (${reason})` : ''}`,
    );

    if (newStatus === 'shipped') {
      this.eventEmitter.emit('order.shipped', {
        orderId: order.id,
        channel: order.channel,
        trackingNumber: order.trackingNumber,
        shippedAt: order.shippedAt,
      });
    }
    if (newStatus === 'cancelled') {
      // StockModule releases reservations and open procurement requests.
      this.eventEmitter.emit('order.cancelled', {
        orderId: order.id,
        channel: order.channel,
        reason: reason ?? null,
      });
    }

    return order;
  }

  async updateShipping(id: string, dto: UpdateShippingDto): Promise<Order> {
    const order = await this.orderRepo.findOneBy({ id });
    if (!order) throw new NotFoundException(`Order ${id} not found`);

    this.assertLifecycleOwner(order);

    order.trackingNumber = dto.trackingNumber;
    if (dto.trackingCarrier) order.trackingCarrier = dto.trackingCarrier;
    if (dto.shippingMethod) order.shippingMethod = dto.shippingMethod;

    // Auto-transition to shipped if currently processing
    if (order.status === 'processing' || order.status === 'confirmed') {
      order.status = 'shipped';
      order.shippedAt = new Date();
    }

    await this.orderRepo.save(order);
    this.logger.log(`Order ${id}: tracking updated → ${dto.trackingNumber}`);

    if (order.status === 'shipped') {
      this.eventEmitter.emit('order.shipped', {
        orderId: order.id,
        channel: order.channel,
        trackingNumber: order.trackingNumber,
        shippedAt: order.shippedAt,
      });
    }

    return order;
  }

  /**
   * Records a shipment the marketplace has already accepted. Unlike
   * updateShipping it also closes orders nobody moved past "pending", because
   * the parcel has left whatever the internal status says.
   */
  async recordShipment(
    id: string,
    shipment: { trackingNumber?: string; carrier?: string; shippedAt: Date },
  ): Promise<void> {
    const order = await this.orderRepo.findOneBy({ id });
    if (!order) throw new NotFoundException(`Order ${id} not found`);
    this.assertLifecycleOwner(order);
    const open = ['pending', 'confirmed', 'processing'].includes(order.status);
    if (shipment.trackingNumber) {
      order.trackingNumber = shipment.trackingNumber;
      order.trackingCarrier = shipment.carrier ?? order.trackingCarrier;
    }
    order.shippedAt = order.shippedAt ?? shipment.shippedAt;
    if (open) order.status = 'shipped';
    await this.orderRepo.save(order);
    if (open)
      this.eventEmitter.emit('order.shipped', {
        orderId: order.id,
        channel: order.channel,
        trackingNumber: order.trackingNumber,
        shippedAt: order.shippedAt,
      });
  }

  async processRefund(id: string, dto: RefundDto): Promise<Order> {
    const order = await this.orderRepo.findOneBy({ id });
    if (!order) throw new NotFoundException(`Order ${id} not found`);

    this.assertLifecycleOwner(order);

    // Must be in a refundable state
    if (
      !canTransition(order.status, 'refund_requested') &&
      order.status !== 'refund_requested'
    ) {
      throw new BadRequestException(
        `Cannot refund order in '${order.status}' state`,
      );
    }

    const refundAmt = parseFloat(dto.amount);
    if (isNaN(refundAmt) || refundAmt <= 0) {
      throw new BadRequestException('Invalid refund amount');
    }

    const totalAmt = parseFloat(order.totalAmount);
    if (refundAmt > totalAmt) {
      throw new BadRequestException(
        `Refund amount $${refundAmt} exceeds order total $${totalAmt}`,
      );
    }

    order.refundAmount = dto.amount;
    order.refundReason = dto.reason ?? null;
    order.status = 'refunded';
    order.refundedAt = new Date();

    await this.orderRepo.save(order);
    this.logger.log(`Order ${id}: refunded $${dto.amount}`);
    return order;
  }

  // ─── Import from marketplace ───

  private assertLifecycleOwner(order: Order) {
    if (order.channel === 'motoark')
      throw new BadRequestException(
        'MotoArk orders must be updated through the signed MotoArk order-events contract',
      );
  }

  async importOrder(data: {
    channel: string;
    connectionId?: string;
    storeId?: string;
    externalOrderId: string;
    externalUrl?: string;
    buyer?: { username?: string; email?: string; name?: string };
    shipping?: Record<string, string>;
    financials: {
      subtotal: string;
      shippingCost?: string;
      tax?: string;
      total: string;
      currency?: string;
      fee?: string;
    };
    items: Array<{
      externalItemId?: string;
      /** Channel listing number (eBay item number); see OrderItem.externalListingId. */
      externalListingId?: string;
      listingId?: string;
      sku?: string;
      title: string;
      quantity: number;
      unitPrice: string;
    }>;
    orderedAt?: Date;
    /** Marketplace state at import (see order-channel-status.util). */
    channelStatus?: string | null;
    channelStatusDetail?: Record<string, string | null> | null;
    channelUpdatedAt?: Date | null;
    shipBy?: Date | null;
    /**
     * A past order brought in for the record (e.g. sales made before the store
     * was added to Omni). Saved like any order but emits no 'order.new': no
     * stock allocation and no cross-store sale sync for an old sale.
     */
    historical?: boolean;
  }): Promise<Order> {
    // Idempotency: check if order already exists
    const existing = await this.orderRepo.findOne({
      where: { channel: data.channel, externalOrderId: data.externalOrderId },
    });
    if (existing) return existing;

    const order = this.orderRepo.create({
      channel: data.channel,
      connectionId: data.connectionId ?? null,
      storeId: data.storeId ?? null,
      externalOrderId: data.externalOrderId,
      externalUrl: data.externalUrl ?? null,
      status: 'pending',
      buyerUsername: data.buyer?.username ?? null,
      buyerEmail: data.buyer?.email ?? null,
      buyerName: data.buyer?.name ?? null,
      shippingName: data.shipping?.name ?? null,
      shippingAddress1: data.shipping?.address1 ?? null,
      shippingAddress2: data.shipping?.address2 ?? null,
      shippingCity: data.shipping?.city ?? null,
      shippingState: data.shipping?.state ?? null,
      shippingZip: data.shipping?.zip ?? null,
      shippingCountry: data.shipping?.country ?? null,
      subtotal: data.financials.subtotal,
      shippingCost: data.financials.shippingCost ?? '0',
      taxAmount: data.financials.tax ?? '0',
      totalAmount: data.financials.total,
      currency: data.financials.currency ?? 'USD',
      marketplaceFee: data.financials.fee ?? '0',
      orderedAt: data.orderedAt ?? new Date(),
      channelStatus: data.channelStatus ?? null,
      channelStatusDetail: data.channelStatusDetail ?? null,
      channelUpdatedAt: data.channelUpdatedAt ?? null,
      shipBy: data.shipBy ?? null,
    });

    // Order + lines commit together. A line that fails to insert must not leave a
    // half-saved order behind: the idempotency check above would then skip it forever.
    const savedOrder = await this.orderRepo.manager.transaction(async (em) => {
      const saved = await em.getRepository(Order).save(order);
      const lines = data.items.map((item) =>
        this.itemRepo.create({
          orderId: saved.id,
          listingId: item.listingId ?? null,
          externalItemId: item.externalItemId ?? null,
          externalListingId: item.externalListingId ?? null,
          sku: item.sku ?? null,
          title: item.title,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          totalPrice: (item.quantity * parseFloat(item.unitPrice)).toFixed(2),
        }),
      );
      if (lines.length) await em.getRepository(OrderItem).save(lines);
      return saved;
    });

    this.logger.log(
      `Imported ${data.historical ? 'past ' : ''}order ${savedOrder.id} from ${data.channel}:${data.externalOrderId} (${data.items.length} items)${data.historical ? ' — history only, no stock allocation or cross-store sync' : ''}`,
    );
    if (data.historical) return savedOrder;

    // Stock allocation (StockModule) and legacy inventory listeners react to this.
    this.eventEmitter.emit('order.new', {
      orderId: savedOrder.id,
      storeId: savedOrder.storeId,
      channel: savedOrder.channel,
      total: savedOrder.totalAmount,
    });
    return savedOrder;
  }
}
