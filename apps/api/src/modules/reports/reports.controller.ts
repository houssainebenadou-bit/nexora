import { Controller, Get, Query } from '@nestjs/common';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';
import { MarginReportDto } from './reports.dto';
import { ReportsService } from './reports.service';

@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  // Margin is cost-derived: MEMBER+ (finance:read), never VIEWER.
  @RequirePermission('finance:read')
  @Get('margin')
  margin(@CurrentAuth() auth: AuthContext, @Query() query: MarginReportDto) {
    return this.reports.margin(auth.organizationId, query);
  }
}
