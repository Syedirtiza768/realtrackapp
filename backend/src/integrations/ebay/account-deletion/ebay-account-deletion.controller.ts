import {
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../../../auth/decorators/public.decorator.js';
import { EbayAccountDeletionService } from './ebay-account-deletion.service.js';

/**
 * eBay Marketplace Account Deletion endpoint, registered in the eBay
 * developer portal as https://app.omnicoreholding.com/api/ebay/account-deletion.
 *
 * - GET ?challenge_code=X: 200 application/json {"challengeResponse":"<hex>"}.
 * - POST: signed notification. 412 if the signature does not verify, 204
 *   once the request is queued (or was already queued).
 *
 * Public (eBay has no JWT); authenticity comes from the challenge token and
 * the x-ebay-signature check.
 */
@ApiTags('integrations-ebay')
@Controller('ebay')
export class EbayAccountDeletionController {
  constructor(private readonly service: EbayAccountDeletionService) {}

  @Public()
  @SkipThrottle({ short: true, medium: true, long: true })
  @Get('account-deletion')
  @ApiOperation({ summary: 'eBay account deletion endpoint challenge' })
  challenge(
    @Query('challenge_code') challengeCode: unknown,
    @Res() res: Response,
  ): void {
    const body = JSON.stringify({
      challengeResponse: this.service.challengeResponse(challengeCode),
    });
    // Written directly so no interceptor, charset suffix or whitespace changes
    // the body eBay hashes against.
    res.status(HttpStatus.OK);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(body);
  }

  @Public()
  @SkipThrottle({ short: true, medium: true, long: true })
  @Post('account-deletion')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'eBay Marketplace Account Deletion notification' })
  async notify(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-ebay-signature') signature: string | undefined,
  ): Promise<void> {
    await this.service.handleNotification(req.rawBody, req.body, signature);
  }
}
