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
  CreateInvoiceDto,
  InvoicePdfDto,
  ListInvoicesDto,
} from './invoices.dto';
import { InvoicesService } from './invoices.service';

@Controller('invoices')
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @RequirePermission('read')
  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ListInvoicesDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const page = await this.invoices.list(
      auth.organizationId,
      query.status,
      auth.role,
      { limit: query.limit, offset: query.offset },
    );
    setPaginationHeaders(res, page);
    return page.items;
  }

  @RequirePermission('invoices:create')
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() dto: CreateInvoiceDto) {
    return this.invoices.create(auth, dto);
  }

  @RequirePermission('read')
  @Get(':id')
  get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.invoices.get(auth.organizationId, id, auth.role);
  }

  /** Marking paid is operational (MEMBER+ via invoices:create). */
  @RequirePermission('invoices:create')
  @HttpCode(200)
  @Post(':id/pay')
  pay(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.invoices.pay(auth, id);
  }

  /** Cancelling is ADMIN+ (invoices:cancel). */
  @RequirePermission('invoices:cancel')
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.invoices.cancel(auth, id);
  }

  // PDF carries the full customer snapshot: MEMBER+ only.
  @RequirePermission('finance:read')
  @Get(':id/pdf')
  async pdf(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Query() query: InvoicePdfDto,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.invoices.pdf(
      auth.organizationId,
      id,
      query.locale ?? 'fr',
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', String(buffer.length));
    res.send(buffer);
  }
}
