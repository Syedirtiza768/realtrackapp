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
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { StoreListScopeDto } from './store-lists.dto.js';

export const STORE_ORDER_VIEWS = [
  'to_ship',
  'cancel_requested',
  'unpaid',
  'shipped',
  'closed',
  'all',
] as const;
export type StoreOrderView = (typeof STORE_ORDER_VIEWS)[number];

export class StoreOrdersQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(STORE_ORDER_VIEWS)
  view?: StoreOrderView;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

class ShipmentDto extends StoreListScopeDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  carrier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  trackingNumber?: string;

  @IsOptional()
  @IsISO8601()
  shippedDate?: string;
}

export class ShipOrderDto extends ShipmentDto {
  /** Leave out to send every line that is still open. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @Matches(/^\d{1,30}$/, { each: true })
  lineItemIds?: string[];

  /** Has to be said: eBay counts parcels without tracking against the seller. */
  @IsOptional()
  @IsBoolean()
  withoutTracking?: boolean;
}

export class CancelOrderDto extends StoreListScopeDto {
  @IsIn([
    'OUT_OF_STOCK_OR_CANNOT_FULFILL',
    'BUYER_ASKED_CANCEL',
    'ADDRESS_ISSUES',
  ])
  reason!: string;
}

export class RefundOrderDto extends StoreListScopeDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @IsIn([
    'BUYER_CANCEL',
    'SELLER_CANCEL',
    'ITEM_NOT_RECEIVED',
    'BUYER_RETURN',
    'ITEM_NOT_AS_DESCRIBED',
    'OTHER_ADJUSTMENT',
    'SHIPPING_DISCOUNT',
  ])
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  comment?: string;

  /** What the user saw as already refunded; another amount stops the refund. */
  @IsNumber()
  @Min(0)
  refundedSoFar!: number;
}

export const RETURN_KINDS = [
  'return',
  'cancellation',
  'not_received',
  'case',
] as const;
export type ReturnKind = (typeof RETURN_KINDS)[number];

export class StoreReturnsQueryDto extends StoreListScopeDto {
  /** Asks eBay again instead of using the answer of the last minute. */
  @IsOptional()
  @IsIn(['yes'])
  refresh?: 'yes';
}

export class RefundPartDto {
  @Matches(/^[A-Z_]{2,40}$/)
  type!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;
}

export const RETURN_ACTIONS = [
  'approve',
  'decline',
  'partial_refund',
  'refund',
  'received',
  'message',
  'tracking',
] as const;
export type ReturnAction = (typeof RETURN_ACTIONS)[number];

export class AnswerReturnDto extends ShipmentDto {
  @IsIn(RETURN_ACTIONS)
  action!: ReturnAction;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  message?: string;

  /** The offer in a partial refund. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount?: number;

  /** The parts of a return refund, as eBay itemised them. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => RefundPartDto)
  parts?: RefundPartDto[];
}
