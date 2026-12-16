import { Controller, Get } from '@nestjs/common';
import { DashboardService } from './dashboard.service';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @RequirePermission('read')
  @Get('summary')
  summary(@CurrentAuth() auth: AuthContext) {
    return this.dashboard.summary(auth.organizationId, undefined, auth.role);
  }
}
