import { Body, Controller, Param, Post } from '@nestjs/common';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsString } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { User } from '../auth/entities/user.entity.js';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator.js';
import { ListingLocalisationService } from './listing-localisation.service.js';

export class LocaliseListingDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  marketplaces!: string[];
}

@Controller('listing-localisation')
export class ListingLocalisationController {
  constructor(private readonly localisation: ListingLocalisationService) {}

  @Post(':sku')
  @RequirePermissions('catalog.update')
  localise(@Param('sku') sku: string, @Body() dto: LocaliseListingDto, @CurrentUser() user: User) {
    return this.localisation.localise(sku, dto.marketplaces, user);
  }
}
