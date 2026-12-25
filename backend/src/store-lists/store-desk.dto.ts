import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { BUYER_MESSAGE_TOPICS } from '../channels/ebay/ebay-trading-desk.util.js';
import { StoreListScopeDto } from './store-lists.dto.js';

/** eBay numbers (items, messages, offers, campaigns) are digits only. */
const EBAY_ID = /^\d{4,30}$/;
/** `1200000000001@EBAY_US` */
const PROMOTION_ID = /^\d{6,24}@EBAY_[A-Z_]{2,16}$/;
/** An eBay member name: no spaces and nothing that could change a request. */
const MEMBER = /^[^\s<>&"']{1,64}$/;
/** `110000000005-10000000000005` */
const ORDER_LINE = /^\d{6,20}-\d{1,20}$/;

export const PROMOTION_ID_PATTERN = PROMOTION_ID;
export const EBAY_ID_PATTERN = EBAY_ID;

export class DeskPageQueryDto extends StoreListScopeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  page?: number;

  /** `yes` reads from eBay again instead of the copy kept for two minutes. */
  @IsOptional()
  @IsIn(['yes'])
  refresh?: 'yes';
}

// ─── Messages ───

export class QuestionsQueryDto extends DeskPageQueryDto {
  @IsOptional()
  @IsIn(['waiting', 'answered', 'all'])
  status?: 'waiting' | 'answered' | 'all';

  /** How far back; eBay keeps 90 days. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;
}

export class AnswerQuestionDto extends StoreListScopeDto {
  @Matches(EBAY_ID)
  messageId!: string;

  @Matches(MEMBER)
  buyer!: string;

  @IsOptional()
  @Matches(EBAY_ID)
  itemId?: string;

  @IsString()
  @MinLength(2)
  @MaxLength(2000)
  body!: string;

  /** Also show the answer on the listing, for every buyer. */
  @IsOptional()
  @IsBoolean()
  showOnListing?: boolean;
}

export class MessageBuyerDto extends StoreListScopeDto {
  @Matches(EBAY_ID)
  itemId!: string;

  @Matches(MEMBER)
  buyer!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(200)
  subject!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(2000)
  body!: string;

  @IsOptional()
  @IsIn(BUYER_MESSAGE_TOPICS)
  topic?: (typeof BUYER_MESSAGE_TOPICS)[number];
}

// ─── Offers ───

export class AnswerOfferDto extends StoreListScopeDto {
  @Matches(EBAY_ID)
  itemId!: string;

  @Matches(EBAY_ID)
  offerId!: string;

  @IsIn(['accept', 'decline', 'counter'])
  action!: 'accept' | 'decline' | 'counter';

  /** The counter-offer, in the listing's currency. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  price?: number;

  @IsOptional()
  @Matches(/^[A-Z]{3}$/)
  currency?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  quantity?: number;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  message?: string;

  /** What the buyer offered, as shown when the answer was chosen. */
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  offered!: number;
}

export class WatcherOffersDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @Matches(EBAY_ID, { each: true })
  itemIds!: string[];

  /** eBay asks for at least 5% off. */
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(90)
  percentOff!: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  message?: string;

  /** Needed above 30% off. */
  @IsOptional()
  @IsBoolean()
  confirmLarge?: boolean;
}

// ─── Feedback ───

export class FeedbackQueryDto extends DeskPageQueryDto {
  @IsOptional()
  @IsIn(['Positive', 'Neutral', 'Negative'])
  rating?: 'Positive' | 'Neutral' | 'Negative';
}

export class ReplyToFeedbackDto extends StoreListScopeDto {
  @Matches(EBAY_ID)
  feedbackId!: string;

  @Matches(MEMBER)
  buyer!: string;

  @IsOptional()
  @Matches(EBAY_ID)
  itemId?: string;

  @IsOptional()
  @Matches(EBAY_ID)
  transactionId?: string;

  @IsOptional()
  @Matches(ORDER_LINE)
  orderLineItemId?: string;

  @IsString()
  @MinLength(2)
  @MaxLength(500)
  text!: string;
}

export class FeedbackTargetDto {
  @Matches(EBAY_ID)
  itemId!: string;

  @Matches(MEMBER)
  buyer!: string;

  @IsOptional()
  @Matches(EBAY_ID)
  transactionId?: string;

  @IsOptional()
  @Matches(ORDER_LINE)
  orderLineItemId?: string;
}

export class LeaveFeedbackDto extends StoreListScopeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(25)
  @Type(() => FeedbackTargetDto)
  sales!: FeedbackTargetDto[];

  @IsString()
  @MinLength(2)
  @MaxLength(500)
  text!: string;
}

// ─── Sales and promoted listings ───

export class PromotionsQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(['DRAFT', 'SCHEDULED', 'RUNNING', 'PAUSED', 'ENDED'])
  status?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @IsOptional()
  @IsIn(['yes'])
  refresh?: 'yes';
}

export class CreateSaleDto extends StoreListScopeDto {
  @IsString()
  @MinLength(3)
  @MaxLength(90)
  name!: string;

  /** eBay takes whole percentages from 5 to 80. */
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(80)
  percentOff!: number;

  /** Leave out to start within minutes. */
  @IsOptional()
  @IsISO8601()
  startDate?: string;

  @IsISO8601()
  endDate!: string;

  /** The listings on sale; leave out with `wholeStore` for every listing. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @Matches(EBAY_ID, { each: true })
  itemIds?: string[];

  @IsOptional()
  @IsBoolean()
  wholeStore?: boolean;

  /** Needed above 30% off, and for a sale on the whole store. */
  @IsOptional()
  @IsBoolean()
  confirmLarge?: boolean;
}

export class AdsQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(['RUNNING', 'PAUSED', 'ENDED', 'SCHEDULED', 'DRAFT'])
  status?: string;

  @IsOptional()
  @IsIn(['yes'])
  refresh?: 'yes';
}

export class CreateCampaignDto extends StoreListScopeDto {
  @IsString()
  @MinLength(3)
  @MaxLength(80)
  name!: string;

  /** The share of the sale price paid to eBay when the ad leads to a sale. */
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(2)
  @Max(100)
  ratePercent!: number;

  /** Needed above 15%. */
  @IsOptional()
  @IsBoolean()
  confirmLarge?: boolean;
}

export class CampaignStateDto extends StoreListScopeDto {
  @IsIn(['pause', 'resume', 'end'])
  to!: 'pause' | 'resume' | 'end';
}

export class CampaignListingsDto extends StoreListScopeDto {
  @IsIn(['add', 'remove'])
  action!: 'add' | 'remove';

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @Matches(EBAY_ID, { each: true })
  itemIds!: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(2)
  @Max(100)
  ratePercent?: number;

  @IsOptional()
  @IsBoolean()
  confirmLarge?: boolean;
}

// ─── Money ───

export class MoneyQueryDto extends StoreListScopeDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;

  @IsOptional()
  @Matches(/^\d{4,20}$/)
  payoutId?: string;

  @IsOptional()
  @IsIn([
    'SALE',
    'REFUND',
    'CREDIT',
    'DISPUTE',
    'NON_SALE_CHARGE',
    'SHIPPING_LABEL',
    'TRANSFER',
    'ADJUSTMENT',
  ])
  type?: string;
}

export class HealthQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(['yes'])
  refresh?: 'yes';
}

export const HEALTH_ACTIONS = [
  'leave_feedback',
  'check_duplicates',
  'end_duplicates',
  'read_store',
  'sale_stale',
  'offer_watchers',
] as const;

export class ApplyHealthDto extends StoreListScopeDto {
  @IsIn(HEALTH_ACTIONS)
  action!: (typeof HEALTH_ACTIONS)[number];
}

export class DeskLogQueryDto extends StoreListScopeDto {
  @IsIn(['buyers', 'promotions'])
  kind!: 'buyers' | 'promotions';
}
