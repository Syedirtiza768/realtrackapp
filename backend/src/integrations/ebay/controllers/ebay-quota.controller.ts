import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../../../rbac/decorators/require-permissions.decorator.js';
import { EbayQuotaService } from '../services/ebay-quota.service.js';

@ApiTags('eBay')
@Controller('ebay/quota')
@RequirePermissions('ebay.view')
export class EbayQuotaController {
  constructor(private readonly quota: EbayQuotaService) {}

  @Get()
  @ApiOperation({ summary: 'What is left today of eBay’s call limits' })
  today() {
    return this.quota.today();
  }
}
