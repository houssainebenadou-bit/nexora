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
import {
  AuthContext,
  CurrentAuth,
  RequirePermission,
  setPaginationHeaders,
} from '../common/common';
import {
  CreateCustomerReturnDto,
  CustomerReturnPdfDto,
  ListCustomerReturnsDto,
} from './returns.dto';
import { CustomerReturnsService } from './returns.service';

@Controller('returns')
export class CustomerReturnsController {
  constructor(private readonly returns: CustomerReturnsService) {}

  @RequirePermission('read')
  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ListCustomerReturnsDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const page = await this.returns.list(
      auth.organizationId,
      { status: query.status, orderId: query.orderId },
      auth.role,
      { limit: query.limit, offset: query.offset },
    );
    setPaginationHeaders(res, page);
    return page.items;
  }

  /** Creating a return confirms it immediately (MEMBER+). */
  @RequirePermission('returns:create')
  @Post()
  create(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateCustomerReturnDto,
  ) {
    return this.returns.create(auth, dto);
  }

  @RequirePermission('read')
  @Get(':id')
  get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.returns.get(auth.organizationId, id, auth.role);
  }

  /** Cancelling reverses the restock; ADMIN+ (returns:cancel). */
  @RequirePermission('returns:cancel')
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.returns.cancel(auth, id);
  }

  // PDF carries the full customer snapshot: MEMBER+ only.
  @RequirePermission('finance:read')
  @Get(':id/pdf')
  async pdf(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Query() query: CustomerReturnPdfDto,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.returns.pdf(
      auth.organizationId,
      id,
      query.lang ?? query.locale ?? 'fr',
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  }
}
