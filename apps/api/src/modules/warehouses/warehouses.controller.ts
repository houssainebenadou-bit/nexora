import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { IsIn, IsOptional } from 'class-validator';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';
import { CreateWarehouseDto, UpdateWarehouseDto } from './warehouses.dto';
import { WarehousesService } from './warehouses.service';

export class ListWarehousesDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  includeArchived?: string;
}

@Controller('warehouses')
export class WarehousesController {
  constructor(private readonly warehouses: WarehousesService) {}

  @RequirePermission('read')
  @Get()
  list(@CurrentAuth() auth: AuthContext, @Query() query: ListWarehousesDto) {
    return this.warehouses.list(
      auth.organizationId,
      query.includeArchived === 'true',
    );
  }

  @RequirePermission('warehouses:manage')
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() dto: CreateWarehouseDto) {
    return this.warehouses.create(auth.organizationId, dto, auth);
  }

  @RequirePermission('warehouses:manage')
  @Patch(':id')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateWarehouseDto,
  ) {
    return this.warehouses.update(auth.organizationId, id, dto, auth);
  }

  @RequirePermission('warehouses:manage')
  @HttpCode(200)
  @Post(':id/default')
  setDefault(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.warehouses.setDefault(auth.organizationId, id, auth);
  }

  /** Soft-archive. */
  @RequirePermission('warehouses:manage')
  @Delete(':id')
  archive(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.warehouses.archive(auth.organizationId, id, auth);
  }
}
