import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../auth/decorators/public.decorator.js';
import { PartsbazarOrderDto } from './partsbazar-orders.dto.js';
import { PartsbazarOrdersGuard } from './partsbazar-orders.guard.js';
import { PartsbazarOrdersService } from './partsbazar-orders.service.js';

/**
 * Orders from partsbazar360.com, server to server. Same paths, statuses and
 * body as the SalvageOS order API it replaces. See
 * docs/integrations/partsbazar360-orders.md.
 */
@ApiTags('partsbazar-orders')
@Controller('partsbazar/orders')
@Public()
@UseGuards(PartsbazarOrdersGuard)
export class PartsbazarOrdersController {
  constructor(private readonly service: PartsbazarOrdersService) {}

  @Post()
  async create(
    @Body() dto: PartsbazarOrderDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.service.receive(dto);
    res.status(data.idempotent ? 200 : 201);
    return { success: true, data };
  }

  @Post(':orderId/cancel')
  @HttpCode(200)
  async cancel(@Param('orderId') orderId: string) {
    return { success: true, data: await this.service.cancel(orderId) };
  }

  @Get(':orderId')
  async status(@Param('orderId') orderId: string) {
    return { success: true, data: await this.service.status(orderId) };
  }
}
