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

export class StudioResolveDto {
  @ApiProperty({ type: [String], maxItems: 2000 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2000)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  skus!: string[];

  @ApiProperty()
  @IsUUID()
  ebayAccountId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  marketplaceId?: string;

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

  @ApiProperty()
  @IsUUID()
  ebayAccountId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  marketplaceId?: string;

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

  @ApiProperty({ enum: ['apply', 'accept', 'hold', 'remove'] })
  @IsIn(['apply', 'accept', 'hold', 'remove'])
  action!: 'apply' | 'accept' | 'hold' | 'remove';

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

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  organizationId?: string;
}
