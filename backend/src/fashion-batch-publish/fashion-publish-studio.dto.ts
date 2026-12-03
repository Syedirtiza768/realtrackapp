import { LIVE_UPDATE_FIELDS } from './fashion-live-update.rules.js';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/** One store + marketplace of a run, with the policies to publish with. */
export class StudioTargetDto {
  @ApiProperty()
  @IsUUID()
  ebayAccountId!: string;

  @ApiProperty()
  @IsString()
  @MaxLength(30)
  marketplaceId!: string;

  @ApiPropertyOptional({ description: 'eBay shipping (fulfillment) policy ID; empty = store default' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  fulfillmentPolicyId?: string;

  @ApiPropertyOptional({ description: 'eBay payment policy ID; empty = store default' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  paymentPolicyId?: string;

  @ApiPropertyOptional({ description: 'eBay return policy ID; empty = store default' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  returnPolicyId?: string;

  @ApiPropertyOptional({ description: 'eBay merchant location key; empty = store default' })
  @IsOptional()
  @IsString()
  @MaxLength(36)
  merchantLocationKey?: string;
}

const TARGETS_DOC = {
  type: () => [StudioTargetDto],
  description:
    'Stores and marketplaces for the run, in order (at most 20). Use this or ebayAccountId/marketplaceId.',
};

export class StudioResolveDto {
  @ApiProperty({ type: [String], maxItems: 2000 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2000)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  skus!: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  ebayAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  marketplaceId?: string;

  @ApiPropertyOptional(TARGETS_DOC)
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => StudioTargetDto)
  targets?: StudioTargetDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class StudioStartDto {
  @ApiProperty({ type: [String], maxItems: 2000 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2000)
  @IsUUID('all', { each: true })
  catalogProductIds!: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  ebayAccountId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  marketplaceId?: string;

  @ApiPropertyOptional(TARGETS_DOC)
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => StudioTargetDto)
  targets?: StudioTargetDto[];

  @ApiProperty({
    description:
      'Check and enrich only; never publishes or writes to the catalogue',
  })
  @IsBoolean()
  dryRun!: boolean;

  @ApiPropertyOptional({
    type: [String],
    description: 'Rows already live on the store to revise',
  })
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  updateLiveProductIds?: string[];

  @ApiPropertyOptional({
    enum: ['update', 'skip'],
    description:
      'A listing already live on the store: `update` it, or `skip` it (default). Listings that are not there are always created (since 2026-12-03)',
  })
  @IsOptional()
  @IsIn(['update', 'skip'])
  onExisting?: 'update' | 'skip';

  @ApiPropertyOptional({
    enum: LIVE_UPDATE_FIELDS,
    isArray: true,
    description:
      'The parts an update sends; every other part keeps its live eBay value. Default: title, description, specifics, photos. A policy or location picked on a target is always sent; send only `policies` to update nothing else',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsIn(LIVE_UPDATE_FIELDS, { each: true })
  updateFields?: string[];

  @ApiPropertyOptional({
    description:
      'Let the AI answer the issues it can: a live run writes its high-confidence fixes and re-checks those rows automatically (since 2026-12-01)',
  })
  @IsOptional()
  @IsBoolean()
  aiFix?: boolean;

  @ApiPropertyOptional({
    description:
      'Skip the AI check: no Claude call and no AI changes; the rule, readiness and eBay checks stay (since 2026-12-03)',
  })
  @IsOptional()
  @IsBoolean()
  skipAi?: boolean;

  @ApiPropertyOptional({
    description:
      'Required for a live run with `skipAi`: the caller confirms the listings are authentic (fashion.review and fashion.authenticity.review)',
  })
  @IsOptional()
  @IsBoolean()
  confirmAuthenticity?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class StudioFixItemDto {
  @ApiProperty()
  @IsUUID()
  productId!: string;

  @ApiPropertyOptional({
    description: 'Inline edit: field to write instead of the recommended fix',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  field?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50000)
  value?: string;
}

export class StudioFixDto {
  @ApiProperty()
  @IsString()
  @MaxLength(60)
  code!: string;

  @ApiProperty({ enum: ['apply', 'accept', 'hold', 'release', 'remove'] })
  @IsIn(['apply', 'accept', 'hold', 'release', 'remove'])
  action!: 'apply' | 'accept' | 'hold' | 'release' | 'remove';

  @ApiProperty({ type: [StudioFixItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => StudioFixItemDto)
  items!: StudioFixItemDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}

export class StudioRecheckDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  productIds!: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    description:
      'Let the AI answer the issues it can: a live run writes its high-confidence fixes and re-checks those rows automatically (since 2026-12-01)',
  })
  @IsOptional()
  @IsBoolean()
  aiFix?: boolean;

  @ApiPropertyOptional({
    description:
      'Skip the AI check: no Claude call and no AI changes; the rule, readiness and eBay checks stay (since 2026-12-03)',
  })
  @IsOptional()
  @IsBoolean()
  skipAi?: boolean;

  @ApiPropertyOptional({
    description:
      'Required for a live run with `skipAi`: the caller confirms the listings are authentic (fashion.review and fashion.authenticity.review)',
  })
  @IsOptional()
  @IsBoolean()
  confirmAuthenticity?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}
