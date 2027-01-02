import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsUUID,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { SaveProductDto } from './save-product.dto.js';

export class ReviewEditDto extends SaveProductDto {
  @IsUUID()
  id!: string;
}

/** POST /api/listings/review-save */
export class ReviewSaveDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ReviewEditDto)
  edits!: ReviewEditDto[];
}

/** PUT /api/listings/review-marks */
export class ReviewMarksDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsUUID(undefined, { each: true })
  ids!: string[];

  @ValidateIf((_, value) => value !== null)
  @IsIn(['reviewed', 'follow_up'])
  status!: 'reviewed' | 'follow_up' | null;
}
