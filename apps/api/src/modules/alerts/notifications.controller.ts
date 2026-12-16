import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { IsIn, IsOptional } from 'class-validator';
import { AlertsService } from './alerts.service';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';

export class ListNotificationsDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  unreadOnly?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  includeResolved?: string;
}

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly alerts: AlertsService) {}

  @RequirePermission('read')
  @Get()
  list(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ListNotificationsDto,
  ) {
    return this.alerts.list(auth.organizationId, {
      unreadOnly: query.unreadOnly === 'true',
      includeResolved: query.includeResolved === 'true',
    });
  }

  // Declared before ':id/read' so "read-all" is never read as an id.
  @RequirePermission('read')
  @HttpCode(200)
  @Post('read-all')
  readAll(@CurrentAuth() auth: AuthContext) {
    return this.alerts.markAllRead(auth.organizationId);
  }

  @RequirePermission('read')
  @HttpCode(200)
  @Post(':id/read')
  read(@CurrentAuth() auth: AuthContext, @Param('id') id: string) {
    return this.alerts.markRead(auth.organizationId, id);
  }
}
