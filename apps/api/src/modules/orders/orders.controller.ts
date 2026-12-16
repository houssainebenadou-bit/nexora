import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { OrdersService } from './orders.service';
import { CreateOrderDto, ListOrdersDto } from './orders.dto';
import {
  AuthContext,
  CurrentAuth,
  RequirePermission,
  setPaginationHeaders,
} from '../common/common';

@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @RequirePermission('read')
  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ListOrdersDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const page = await this.orders.list(auth.organizationId, query.status, {
      limit: query.limit,
      offset: query.offset,
      role: auth.role,
    });
    setPaginationHeaders(res, page);
    return page.items;
  }

  /** 201 for a new order, 200 when the idempotency key is replayed. */
  @RequirePermission('orders:create')
  @Post()
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateOrderDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { order, replayed } = await this.orders.create(
      auth.organizationId,
      dto,
      auth,
    );
    res.status(replayed ? 200 : 201);
    return order;
  }

  /** Idempotent: cancelling twice returns the order unchanged. */
  @RequirePermission('orders:cancel')
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.orders.cancel(auth.organizationId, id, auth);
  }
}
