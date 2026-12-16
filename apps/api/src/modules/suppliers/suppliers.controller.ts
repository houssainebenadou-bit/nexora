import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';
import {
  CreateSupplierDto,
  SearchSuppliersDto,
  UpdateSupplierDto,
} from './suppliers.dto';
import { SuppliersService } from './suppliers.service';

@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @RequirePermission('read')
  @Get()
  list(@CurrentAuth() auth: AuthContext, @Query() query: SearchSuppliersDto) {
    return this.suppliers.list(
      auth.organizationId,
      query.q,
      query.includeArchived === 'true',
      auth.role,
    );
  }

  @RequirePermission('suppliers:create')
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() dto: CreateSupplierDto) {
    return this.suppliers.create(auth.organizationId, dto, auth);
  }

  @RequirePermission('suppliers:update')
  @Patch(':id')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateSupplierDto,
  ) {
    return this.suppliers.update(auth.organizationId, id, dto, auth);
  }

  /** Soft-archive. */
  @RequirePermission('suppliers:delete')
  @Delete(':id')
  archive(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.suppliers.archive(auth.organizationId, id, auth);
  }

  @RequirePermission('suppliers:update')
  @HttpCode(200)
  @Post(':id/restore')
  restore(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.suppliers.restore(auth.organizationId, id, auth);
  }
}
