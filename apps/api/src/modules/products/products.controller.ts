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
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';
import { ProductsService } from './products.service';
import {
  CreateProductDto,
  ImportProductsDto,
  ListLotsDto,
  SearchProductsDto,
  StockMovementDto,
  UpdateProductDto,
} from './products.dto';

@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @RequirePermission('read')
  @Get()
  list(@CurrentAuth() auth: AuthContext, @Query() query: SearchProductsDto) {
    return this.products.list(auth.organizationId, query.q, query.categoryId, query.includeArchived === 'true', auth.role);
  }

  // Declared before ':id' routes so "import" is never read as a product id.
  @RequirePermission('products:import')
  @HttpCode(200)
  @Post('import')
  import(@CurrentAuth() auth: AuthContext, @Body() dto: ImportProductsDto) {
    return this.products.importRows(auth.organizationId, dto.rows, dto.warehouseId, auth);
  }

  @RequirePermission('read')
  @Get(':id')
  get(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.products.get(auth.organizationId, id, auth.role);
  }

  @RequirePermission('products:create')
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() dto: CreateProductDto) {
    return this.products.create(auth.organizationId, dto, auth);
  }

  @RequirePermission('products:update')
  @Patch(':id')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateProductDto,
  ) {
    return this.products.update(auth.organizationId, id, dto, auth);
  }

  /** Soft-archive (history preserved); restore brings it back. */
  @RequirePermission('products:delete')
  @Delete(':id')
  archive(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.products.archive(auth.organizationId, id, auth);
  }

  @RequirePermission('products:delete')
  @HttpCode(200)
  @Post(':id/restore')
  restore(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.products.restore(auth.organizationId, id, auth);
  }

  @RequirePermission('read')
  @Get(':id/lots')
  lots(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Query() query: ListLotsDto,
  ) {
    return this.products.listLots(auth.organizationId, id, query.warehouseId);
  }

  @RequirePermission('read')
  @Get(':id/stock-movements')
  movements(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.products.movements(auth.organizationId, id);
  }

  @RequirePermission('stock:move')
  @Post(':id/stock-movements')
  move(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: StockMovementDto,
  ) {
    return this.products.moveStock(auth.organizationId, id, dto, auth);
  }
}
