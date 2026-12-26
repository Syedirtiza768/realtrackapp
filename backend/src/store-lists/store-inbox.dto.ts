import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { EBAY_ID_PATTERN } from './store-desk.dto.js';
import { StoreListScopeDto } from './store-lists.dto.js';

export class InboxQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(['waiting', 'all'])
  status?: 'waiting' | 'all';

  /** How far back; eBay keeps 90 days. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;

  @IsOptional()
  @IsIn(['yes'])
  refresh?: 'yes';
}

export class ConversationQueryDto extends StoreListScopeDto {
  @Matches(EBAY_ID_PATTERN)
  messageId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;
}

export class ReplyDraftDto extends StoreListScopeDto {
  @Matches(EBAY_ID_PATTERN)
  messageId!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;

  /** A new draft, even when there is a recent one. */
  @IsOptional()
  @IsBoolean()
  again?: boolean;
}

export class ReplyDraftsSwitchDto extends StoreListScopeDto {
  @IsBoolean()
  enabled!: boolean;
}
