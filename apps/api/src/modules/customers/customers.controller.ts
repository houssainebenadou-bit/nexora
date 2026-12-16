import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CustomersService } from './customers.service';
import {
  CreateCustomerDto,
  SearchCustomersDto,
  UpdateCustomerDto,
  UpdateCustomerNotesDto,
} from './customers.dto';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @RequirePermission('read')
  @Get()
  list(@CurrentAuth() auth: AuthContext, @Query() query: SearchCustomersDto) {
    return this.customers.list(auth.organizationId, query.q, query.includeArchived === 'true', auth.role);
  }

  @RequirePermission('customers:create')
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() dto: CreateCustomerDto) {
    return this.customers.create(auth.organizationId, dto, auth);
  }

  /** Customer 360: profile, lifetime stats, history and timeline. */
  @RequirePermission('read')
  @Get(':id/360')
  get360(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.customers.get360(auth.organizationId, id, auth.role);
  }

  /** Internal notes (MEMBER+; profile edits stay ADMIN+). */
  @RequirePermission('customers:notes')
  @Patch(':id/notes')
  updateNotes(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateCustomerNotesDto,
  ) {
    return this.customers.updateNotes(auth.organizationId, id, dto, auth);
  }

  @RequirePermission('customers:update')
  @Patch(':id')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateCustomerDto,
  ) {
    return this.customers.update(auth.organizationId, id, dto, auth);
  }

  /** Soft-archive. */
  @RequirePermission('customers:delete')
  @Delete(':id')
  archive(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.customers.archive(auth.organizationId, id, auth);
  }

  @RequirePermission('customers:update')
  @HttpCode(200)
  @Post(':id/restore')
  restore(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.customers.restore(auth.organizationId, id, auth);
  }
}
