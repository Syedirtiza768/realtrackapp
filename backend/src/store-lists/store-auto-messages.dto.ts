import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  MESSAGE_MAX,
  MESSAGE_TRIGGERS,
  type MessageTrigger,
} from './auto-message.util.js';
import { StoreListScopeDto } from './store-lists.dto.js';

export const MESSAGE_MODES = ['off', 'test', 'on'] as const;
export type MessageMode = (typeof MESSAGE_MODES)[number];

/** What the list of messages can be narrowed to. */
export const MESSAGE_VIEWS = [
  'all',
  'open',
  'sent',
  'problems',
  'skipped',
  'test',
] as const;
export type MessageView = (typeof MESSAGE_VIEWS)[number];

export class MessageListQueryDto extends StoreListScopeDto {
  @IsOptional()
  @IsIn(MESSAGE_VIEWS)
  view?: MessageView;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  page?: number;
}

export class MessageModeDto extends StoreListScopeDto {
  @IsIn(MESSAGE_MODES)
  mode!: MessageMode;
}

export class MessageTextDto extends StoreListScopeDto {
  @IsIn(MESSAGE_TRIGGERS)
  trigger!: MessageTrigger;

  @IsString()
  @MinLength(2)
  @MaxLength(200)
  subject!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(MESSAGE_MAX)
  body!: string;
}

export class SaveMessageRuleDto extends MessageTextDto {
  /** Left out for a new message. */
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  /** At most 30 days; eBay stops messages 90 days after the sale. */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(43_200)
  delayMinutes!: number;

  @IsBoolean()
  enabled!: boolean;
}

export class CopyMessagesDto extends StoreListScopeDto {
  @IsUUID()
  fromStoreId!: string;
}

export class SaveMeasurementsDto extends StoreListScopeDto {
  @IsUUID()
  messageId!: string;

  @IsString()
  @MaxLength(100)
  sku!: string;

  @IsIn(['in', 'cm'])
  unit!: 'in' | 'cm';

  /** With `values`: the garment type and the numbers. Without: only confirms the unit. */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  templateId?: string;

  @IsOptional()
  @IsObject()
  values?: Record<string, number>;
}
