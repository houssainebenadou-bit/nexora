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
  CreateDeliveryNoteDto,
  DeliverDeliveryNoteDto,
  DeliveryNotePdfDto,
  ListDeliveryNotesDto,
} from './delivery-notes.dto';
import { DeliveryNotesService } from './delivery-notes.service';

/** Creation hangs off the order: POST /orders/:id/delivery-note. */
@Controller('orders')
export class OrderDeliveryNoteController {
  constructor(private readonly deliveryNotes: DeliveryNotesService) {}

  /** 201 for a new note, 200 when the order already has one. */
  @RequirePermission('delivery-notes:create')
  @Post(':id/delivery-note')
  async create(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: CreateDeliveryNoteDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { note, created } = await this.deliveryNotes.createForOrder(
      auth,
      id,
      dto,
    );
    res.status(created ? 201 : 200);
    return note;
  }
}

@Controller('delivery-notes')
export class DeliveryNotesController {
  constructor(private readonly deliveryNotes: DeliveryNotesService) {}

  @RequirePermission('read')
  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ListDeliveryNotesDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const page = await this.deliveryNotes.list(
      auth.organizationId,
      query.status,
      auth.role,
      { limit: query.limit, offset: query.offset },
    );
    setPaginationHeaders(res, page);
    return page.items;
  }

  @RequirePermission('read')
  @Get(':id')
  get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.deliveryNotes.get(auth.organizationId, id, auth.role);
  }

  /** Marking delivered is operational (MEMBER+). */
  @RequirePermission('delivery-notes:create')
  @HttpCode(200)
  @Post(':id/deliver')
  deliver(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: DeliverDeliveryNoteDto,
  ) {
    return this.deliveryNotes.deliver(auth, id, dto);
  }

  /** Cancelling is ADMIN+ (delivery-notes:cancel). */
  @RequirePermission('delivery-notes:cancel')
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.deliveryNotes.cancel(auth, id);
  }

  // PDF carries the full customer snapshot/address: MEMBER+ only.
  @RequirePermission('finance:read')
  @Get(':id/pdf')
  async pdf(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Query() query: DeliveryNotePdfDto,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.deliveryNotes.pdf(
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
