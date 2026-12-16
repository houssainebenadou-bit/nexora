import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';
import { StockCountDto, TransferStockDto } from './stock.dto';
import { StockService } from './stock.service';

@Controller('stock')
export class StockController {
  constructor(private readonly stock: StockService) {}

  @RequirePermission('stock:move')
  @HttpCode(200)
  @Post('transfers')
  transfer(@CurrentAuth() auth: AuthContext, @Body() dto: TransferStockDto) {
    return this.stock.transfer(auth.organizationId, dto, auth);
  }

  @RequirePermission('stock:move')
  @HttpCode(200)
  @Post('counts/preview')
  countPreview(@CurrentAuth() auth: AuthContext, @Body() dto: StockCountDto) {
    return this.stock.countPreview(auth.organizationId, dto);
  }

  @RequirePermission('stock:move')
  @HttpCode(200)
  @Post('counts/apply')
  countApply(@CurrentAuth() auth: AuthContext, @Body() dto: StockCountDto) {
    return this.stock.countApply(auth.organizationId, dto, auth);
  }
}
