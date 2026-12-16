import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { AuthContext, CurrentAuth, RequirePermission } from './common';
import {
  CreatePurchaseOrderDto,
  ListPurchaseOrdersDto,
  ReceivePurchaseOrderDto,
  UpdatePurchaseOrderDto,
} from './purchases.dto';
import { PurchasesService } from './purchases.service';

@Controller('purchase-orders')
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  @RequirePermission('read')
  @Get()
  list(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ListPurchaseOrdersDto,
  ) {
    return this.purchases.list(auth.organizationId, query.status);
  }

  @RequirePermission('purchases:create')
  @Post()
  create(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreatePurchaseOrderDto,
  ) {
    return this.purchases.create(auth, dto);
  }

  @RequirePermission('read')
  @Get(':id')
  get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.purchases.get(auth.organizationId, id);
  }

  /** Draft-only edit. */
  @RequirePermission('purchases:create')
  @Patch(':id')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdatePurchaseOrderDto,
  ) {
    return this.purchases.update(auth, id, dto);
  }

  @RequirePermission('purchases:create')
  @HttpCode(200)
  @Post(':id/submit')
  submit(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.purchases.submit(auth, id);
  }

  @RequirePermission('purchases:approve')
  @HttpCode(200)
  @Post(':id/approve')
  approve(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.purchases.approve(auth, id);
  }

  @RequirePermission('purchases:receive')
  @HttpCode(200)
  @Post(':id/receive')
  receive(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: ReceivePurchaseOrderDto,
  ) {
    return this.purchases.receive(auth, id, dto);
  }

  @RequirePermission('purchases:cancel')
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.purchases.cancel(auth, id);
  }
}
