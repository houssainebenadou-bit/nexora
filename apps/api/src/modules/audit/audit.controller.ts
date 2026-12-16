import { Controller, Get, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { AuditService } from './audit.service';
import { AuthContext, CurrentAuth, RequirePermission, trim } from '../common/common';

export class ListAuditDto {
  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  action?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  entity?: string;

  @trim()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  actorId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

/** Read-only: the audit trail has no create/update/delete routes. */
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @RequirePermission('audit:read')
  @Get()
  list(@CurrentAuth() auth: AuthContext, @Query() query: ListAuditDto) {
    return this.audit.list(auth.organizationId, query);
  }
}
