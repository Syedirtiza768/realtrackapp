import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { User } from '../auth/entities/user.entity.js';
import { RequireAnyPermission } from '../rbac/decorators/require-permissions.decorator.js';
import {
  isProductVertical,
  type ProductVertical,
} from '../verticals/vertical.types.js';
import { StoreBuyersService } from './store-buyers.service.js';
import {
  HEALTH_ACTION_NEEDS,
  StoreHealthService,
} from './store-health.service.js';
import {
  AdsQueryDto,
  AnswerOfferDto,
  AnswerQuestionDto,
  ApplyHealthDto,
  CampaignListingsDto,
  CampaignStateDto,
  CreateCampaignDto,
  CreateDiscountDto,
  CreateSaleDto,
  DeskLogQueryDto,
  DeskPageQueryDto,
  EBAY_ID_PATTERN,
  FeedbackQueryDto,
  HealthQueryDto,
  LeaveFeedbackDto,
  MessageBuyerDto,
  MoneyQueryDto,
  PROMOTION_ID_PATTERN,
  PromotionsQueryDto,
  QuestionsQueryDto,
  ReplyToFeedbackDto,
  WatcherOffersDto,
} from './store-desk.dto.js';
import {
  LiveChangesDto,
  LiveChangesQueryDto,
  LiveListingsQueryDto,
  StoreListScopeDto,
} from './store-lists.dto.js';
import { StoreListsService } from './store-lists.service.js';
import { StoreLiveService } from './store-live.service.js';
import { StoreMarketingService } from './store-marketing.service.js';
import {
  AnswerReturnDto,
  CancelOrderDto,
  RefundOrderDto,
  RETURN_KINDS,
  ShipOrderDto,
  StoreOrdersQueryDto,
  StoreReturnsQueryDto,
  type ReturnKind,
} from './store-orders.dto.js';
import { StoreOrdersService } from './store-orders.service.js';
import { StoreReturnsService } from './store-returns.service.js';
import {
  ANY_STORE_WORKSPACE_PERMISSION,
  inStoreVertical,
  StoreWorkspaceAccess,
  type StoreCapability,
} from './store-vertical.scope.js';

const kindPipe = new ParseEnumPipe(
  Object.fromEntries(RETURN_KINDS.map((k) => [k, k])),
);
/** eBay ids are digits; anything else would change the address that is called. */
const matching = (pattern: RegExp) => ({
  transform: (v: string) => {
    if (!pattern.test(v)) throw new BadRequestException('Unknown number');
    return v;
  },
});
const idPipe = matching(/^\d{1,30}$/);
const ebayIdPipe = matching(EBAY_ID_PATTERN);
const promotionPipe = matching(PROMOTION_ID_PATTERN);

/** The address uses the workspace's own word: /auto-parts, /fashion, /business-industrial. */
const VERTICAL_OF: Record<string, ProductVertical> = {
  'auto-parts': 'automotive',
  fashion: 'fashion',
  'business-industrial': 'business_industrial',
};

/** Photo templates are set up for auto parts stores only (docs/product/store-workspace.md). */
const AUTO_ONLY_LIVE_ACTIONS = new Set(['photos', 'restore_photos']);

/**
 * The store workspace of every vertical: the same services as the Auto Parts
 * page (live listings, orders, returns), plus buyer messages, offers,
 * feedback, sales, promoted listings and payouts. Each route first checks what
 * the user may do in that vertical, then runs inside the vertical's scope so
 * only that vertical's stores can be opened.
 *
 * The decorator lets in anyone with at least one workspace permission; the
 * real check is `go`, per capability. Rules: docs/product/store-workspace.md.
 */
@ApiTags('store-workspace')
@ApiBearerAuth()
@RequireAnyPermission(...ANY_STORE_WORKSPACE_PERMISSION)
@Controller('store-workspace/:workspace')
export class StoreWorkspaceController {
  constructor(
    private readonly access: StoreWorkspaceAccess,
    private readonly lists: StoreListsService,
    private readonly live: StoreLiveService,
    private readonly orders: StoreOrdersService,
    private readonly returns: StoreReturnsService,
    private readonly buyers: StoreBuyersService,
    private readonly marketing: StoreMarketingService,
    private readonly healthService: StoreHealthService,
  ) {}

  private vertical(workspace: string): ProductVertical {
    const vertical = VERTICAL_OF[workspace] ?? workspace;
    if (!isProductVertical(vertical))
      throw new NotFoundException('Unknown workspace');
    return vertical;
  }

  private async go<T>(
    user: User,
    workspace: string,
    capability: StoreCapability,
    work: () => Promise<T>,
  ): Promise<T> {
    const vertical = this.vertical(workspace);
    await this.access.assert(user, capability, vertical);
    return inStoreVertical(vertical, work);
  }

  // ─── Stores ───

  /** The vertical's connected stores, and what this user may do in them. */
  @Get('stores')
  async stores(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Query() scope: StoreListScopeDto,
  ) {
    const vertical = this.vertical(workspace);
    const may = await this.access.capabilities(user, vertical);
    if (!may.view) await this.access.assert(user, 'view', vertical);
    const found = await inStoreVertical(vertical, () =>
      this.lists.stores(user, scope.organizationId),
    );
    return { ...found, vertical, may };
  }

  /**
   * Every store of the workspace with what waits in it: late orders, orders
   * due today, cancellation requests, refused changes. Omni's own data only.
   */
  @Get('attention')
  async attention(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Query() scope: StoreListScopeDto,
  ) {
    const vertical = this.vertical(workspace);
    const may = await this.access.capabilities(user, vertical);
    if (!may.view) await this.access.assert(user, 'view', vertical);
    const found = await inStoreVertical(vertical, () =>
      this.lists.stores(user, scope.organizationId),
    );
    const waiting = await this.healthService.attention(
      found.stores.map((s) => s.storeId),
      may.buyers,
    );
    return {
      vertical,
      may,
      disconnected: found.disconnected,
      stores: found.stores.map((s) => ({
        storeId: s.storeId,
        storeName: s.storeName,
        marketplaceId: s.marketplaceId,
        canEdit: s.canEdit,
        onEbay: s.onEbay,
        toSend: may.buyers ? s.toSend : 0,
        ...waiting.get(s.storeId),
      })),
    };
  }

  @Get(':storeId/limits')
  limits(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'view', () =>
      this.marketing.sellingLimit(user, scope.organizationId, storeId),
    );
  }

  // ─── Store health ───

  /** Findings with their reasons; what is shown follows what the user may see. */
  @Get(':storeId/health')
  async health(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: HealthQueryDto,
  ) {
    const may = await this.access.capabilities(user, this.vertical(workspace));
    return this.go(user, workspace, 'view', () =>
      this.healthService.health(
        user,
        query.organizationId,
        storeId,
        may,
        query.refresh === 'yes',
      ),
    );
  }

  /** One click: the action's own right is checked, then the usual path runs. */
  @Post(':storeId/health/apply')
  applyHealth(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: ApplyHealthDto,
  ) {
    return this.go(user, workspace, HEALTH_ACTION_NEEDS[dto.action], () =>
      this.healthService.apply(user, dto.organizationId, storeId, dto.action),
    );
  }

  // ─── Live on eBay ───

  @Get(':storeId/live')
  liveListings(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: LiveListingsQueryDto,
  ) {
    return this.go(user, workspace, 'view', () =>
      this.live.list(user, storeId, query),
    );
  }

  @Get(':storeId/live/changes')
  liveChanges(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: LiveChangesQueryDto,
  ) {
    return this.go(user, workspace, 'view', () =>
      this.live.changes(user, query.organizationId, storeId, query.batchId),
    );
  }

  @Post(':storeId/live/changes')
  async changeLive(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: LiveChangesDto,
  ) {
    if (
      this.vertical(workspace) !== 'automotive' &&
      AUTO_ONLY_LIVE_ACTIONS.has(dto.action)
    )
      throw new BadRequestException(
        'Photo templates are not set up for this workspace.',
      );
    return this.go(user, workspace, 'listings', () =>
      this.live.request(user, storeId, dto),
    );
  }

  @Post(':storeId/live/refresh')
  refreshLive(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'listings', () =>
      this.live.refreshStore(user, scope.organizationId, storeId),
    );
  }

  /** Reads one listing from eBay for editing. */
  @Get(':storeId/live/:itemId')
  liveListing(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('itemId', ebayIdPipe) itemId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'listings', () =>
      this.live.details(user, scope.organizationId, storeId, itemId),
    );
  }

  @Get(':storeId/policies')
  policies(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'view', () =>
      this.live.policies(user, scope.organizationId, storeId),
    );
  }

  // ─── Orders ───

  @Get(':storeId/orders')
  orderList(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: StoreOrdersQueryDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.orders.list(user, storeId, query),
    );
  }

  @Get(':storeId/orders/:id')
  order(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.orders.details(user, scope.organizationId, storeId, id),
    );
  }

  @Post(':storeId/orders/:id/ship')
  ship(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShipOrderDto,
  ) {
    return this.go(user, workspace, 'ship', () =>
      this.orders.ship(user, storeId, id, dto),
    );
  }

  @Post(':storeId/orders/:id/cancel')
  cancel(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelOrderDto,
  ) {
    return this.go(user, workspace, 'refund', () =>
      this.orders.cancel(user, storeId, id, dto),
    );
  }

  @Post(':storeId/orders/:id/refund')
  refund(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RefundOrderDto,
  ) {
    return this.go(user, workspace, 'refund', () =>
      this.orders.refund(user, storeId, id, dto),
    );
  }

  // ─── Returns ───

  @Get(':storeId/returns')
  returnList(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: StoreReturnsQueryDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.returns.list(user, storeId, query),
    );
  }

  @Get(':storeId/returns/return/:id/photos')
  returnPhotos(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('id', idPipe) id: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.returns.photos(user, scope.organizationId, storeId, id),
    );
  }

  @Get(':storeId/returns/:kind/:id')
  returnDetails(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('kind', kindPipe) kind: ReturnKind,
    @Param('id', idPipe) id: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.returns.details(user, scope.organizationId, storeId, kind, id),
    );
  }

  /** Answers that give money back also need the refund right (checked in the service). */
  @Post(':storeId/returns/:kind/:id')
  answerReturn(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('kind', kindPipe) kind: ReturnKind,
    @Param('id', idPipe) id: string,
    @Body() dto: AnswerReturnDto,
  ) {
    return this.go(user, workspace, 'answer', () =>
      this.returns.answer(user, storeId, kind, id, dto),
    );
  }

  // ─── Messages ───

  @Get(':storeId/questions')
  questions(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: QuestionsQueryDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.buyers.questions(user, storeId, query),
    );
  }

  @Post(':storeId/questions/answer')
  answerQuestion(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: AnswerQuestionDto,
  ) {
    return this.go(user, workspace, 'answer', () =>
      this.buyers.answerQuestion(user, storeId, dto),
    );
  }

  @Get(':storeId/inbox')
  inbox(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: QuestionsQueryDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.buyers.inbox(user, storeId, query),
    );
  }

  @Get(':storeId/inbox/:messageId')
  inboxMessage(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('messageId', ebayIdPipe) messageId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.buyers.inboxMessage(user, scope.organizationId, storeId, messageId),
    );
  }

  @Post(':storeId/messages')
  messageBuyer(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: MessageBuyerDto,
  ) {
    return this.go(user, workspace, 'answer', () =>
      this.buyers.messageBuyer(user, storeId, dto),
    );
  }

  // ─── Offers ───

  @Get(':storeId/offers')
  offers(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: DeskPageQueryDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.buyers.offers(user, storeId, query),
    );
  }

  /** Accepting an offer makes a sale, so it needs the same right as a price change. */
  @Post(':storeId/offers/answer')
  async answerOffer(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: AnswerOfferDto,
  ) {
    if (dto.action !== 'decline')
      await this.access.assert(user, 'listings', this.vertical(workspace));
    return this.go(user, workspace, 'answer', () =>
      this.buyers.answerOffer(user, storeId, dto),
    );
  }

  @Get(':storeId/offers/watchers')
  watcherListings(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: DeskPageQueryDto,
  ) {
    return this.go(user, workspace, 'view', () =>
      this.marketing.watcherListings(user, storeId, query),
    );
  }

  @Post(':storeId/offers/watchers')
  offerToWatchers(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: WatcherOffersDto,
  ) {
    return this.go(user, workspace, 'promotions', () =>
      this.marketing.offerToWatchers(user, storeId, dto),
    );
  }

  // ─── Feedback ───

  @Get(':storeId/feedback')
  feedback(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: FeedbackQueryDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.buyers.feedback(user, storeId, query),
    );
  }

  @Get(':storeId/feedback/awaiting')
  awaitingFeedback(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: DeskPageQueryDto,
  ) {
    return this.go(user, workspace, 'buyers', () =>
      this.buyers.awaitingFeedback(user, storeId, query),
    );
  }

  @Post(':storeId/feedback/reply')
  replyToFeedback(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: ReplyToFeedbackDto,
  ) {
    return this.go(user, workspace, 'answer', () =>
      this.buyers.replyToFeedback(user, storeId, dto),
    );
  }

  @Post(':storeId/feedback/leave')
  leaveFeedback(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: LeaveFeedbackDto,
  ) {
    return this.go(user, workspace, 'answer', () =>
      this.buyers.leaveFeedback(user, storeId, dto),
    );
  }

  // ─── Sales ───

  @Get(':storeId/promotions')
  promotions(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: PromotionsQueryDto,
  ) {
    return this.go(user, workspace, 'view', () =>
      this.marketing.promotions(user, storeId, query),
    );
  }

  @Post(':storeId/promotions/sales')
  createSale(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: CreateSaleDto,
  ) {
    return this.go(user, workspace, 'promotions', () =>
      this.marketing.createSale(user, storeId, dto),
    );
  }

  @Get(':storeId/promotions/sales/:promotionId')
  sale(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('promotionId', promotionPipe) promotionId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'view', () =>
      this.marketing.sale(user, scope.organizationId, storeId, promotionId),
    );
  }

  @Post(':storeId/promotions/sales/:promotionId/end')
  endSale(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('promotionId', promotionPipe) promotionId: string,
    @Body() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'promotions', () =>
      this.marketing.endSale(user, scope.organizationId, storeId, promotionId),
    );
  }

  @Post(':storeId/promotions/discounts')
  createDiscount(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: CreateDiscountDto,
  ) {
    return this.go(user, workspace, 'promotions', () =>
      this.marketing.createDiscount(user, storeId, dto),
    );
  }

  @Get(':storeId/promotions/discounts/:promotionId')
  discount(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('promotionId', promotionPipe) promotionId: string,
    @Query() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'view', () =>
      this.marketing.discount(user, scope.organizationId, storeId, promotionId),
    );
  }

  /** Volume pricing, order discounts and coupons: pause, resume or end. */
  @Post(':storeId/promotions/:promotionId/:to')
  pausePromotion(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('promotionId', promotionPipe) promotionId: string,
    @Param(
      'to',
      new ParseEnumPipe({ pause: 'pause', resume: 'resume', end: 'end' }),
    )
    to: 'pause' | 'resume' | 'end',
    @Body() scope: StoreListScopeDto,
  ) {
    return this.go(user, workspace, 'promotions', () =>
      to === 'end'
        ? this.marketing.endDiscount(
            user,
            scope.organizationId,
            storeId,
            promotionId,
          )
        : this.marketing.pausePromotion(
            user,
            scope.organizationId,
            storeId,
            promotionId,
            to === 'resume',
          ),
    );
  }

  // ─── Promoted listings ───

  @Get(':storeId/ads')
  campaigns(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: AdsQueryDto,
  ) {
    return this.go(user, workspace, 'view', () =>
      this.marketing.campaigns(user, storeId, query),
    );
  }

  @Post(':storeId/ads')
  createCampaign(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() dto: CreateCampaignDto,
  ) {
    return this.go(user, workspace, 'promotions', () =>
      this.marketing.createCampaign(user, storeId, dto),
    );
  }

  @Post(':storeId/ads/:campaignId/state')
  campaignState(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('campaignId', ebayIdPipe) campaignId: string,
    @Body() dto: CampaignStateDto,
  ) {
    return this.go(user, workspace, 'promotions', () =>
      this.marketing.campaignState(user, storeId, campaignId, dto),
    );
  }

  @Post(':storeId/ads/:campaignId/listings')
  campaignListings(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('campaignId', ebayIdPipe) campaignId: string,
    @Body() dto: CampaignListingsDto,
  ) {
    return this.go(user, workspace, 'promotions', () =>
      this.marketing.campaignListings(user, storeId, campaignId, dto),
    );
  }

  // ─── Money ───

  @Get(':storeId/money')
  money(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: MoneyQueryDto,
  ) {
    return this.go(user, workspace, 'money', () =>
      this.marketing.money(user, storeId, query),
    );
  }

  @Get(':storeId/money/entries')
  moneyEntries(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: MoneyQueryDto,
  ) {
    return this.go(user, workspace, 'money', () =>
      this.marketing.moneyEntries(user, storeId, query),
    );
  }

  // ─── What was sent ───

  @Get(':storeId/desk-log')
  log(
    @CurrentUser() user: User,
    @Param('workspace') workspace: string,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Query() query: DeskLogQueryDto,
  ) {
    return query.kind === 'buyers'
      ? this.go(user, workspace, 'buyers', () =>
          this.buyers.log(user, query.organizationId, storeId),
        )
      : this.go(user, workspace, 'view', () =>
          this.marketing.log(user, query.organizationId, storeId),
        );
  }
}
