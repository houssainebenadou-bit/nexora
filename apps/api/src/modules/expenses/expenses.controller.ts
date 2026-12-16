import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';
import {
  CreateExpenseDto,
  ListExpensesDto,
  TreasurySummaryDto,
  UpdateExpenseDto,
} from './expenses.dto';
import { ExpensesService } from './expenses.service';

@Controller('expenses')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @RequirePermission('read')
  @Get()
  list(@CurrentAuth() auth: AuthContext, @Query() query: ListExpensesDto) {
    return this.expenses.list(auth.organizationId, query);
  }

  /** Creating is operational (MEMBER+). */
  @RequirePermission('expenses:create')
  @Post()
  create(@CurrentAuth() auth: AuthContext, @Body() dto: CreateExpenseDto) {
    return this.expenses.create(auth, dto);
  }

  /** Editing/deleting is ADMIN+ (expenses:manage). */
  @RequirePermission('expenses:manage')
  @Patch(':id')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateExpenseDto,
  ) {
    return this.expenses.update(auth, id, dto);
  }

  @RequirePermission('expenses:manage')
  @Delete(':id')
  remove(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.expenses.remove(auth, id);
  }
}

@Controller('treasury')
export class TreasuryController {
  constructor(private readonly expenses: ExpensesService) {}

  // Treasury summary carries COGS/gross margin/net profit:
  // MEMBER+ (finance:read), never VIEWER.
  @RequirePermission('finance:read')
  @Get('summary')
  summary(
    @CurrentAuth() auth: AuthContext,
    @Query() query: TreasurySummaryDto,
  ) {
    return this.expenses.treasurySummary(auth.organizationId, query);
  }
}
