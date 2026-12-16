import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Res,
} from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { Response } from 'express';
import { AccountService } from './account.service';
import { AuthRateLimiter } from '../auth/auth-rate-limit';
import { clearRefreshCookie } from '../auth/auth.controller';
import { AuthContext, CurrentAuth, RequirePermission } from '../common/common';

export class DeleteAccountDto {
  // Current password, re-entered to confirm the irreversible deletion.
  // No minimum beyond non-empty: a wrong password gets a generic 401.
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}

/**
 * Account data rights (export / deletion). Any authenticated role may
 * use these for their own account — the tenant context only proves
 * the session; every query is scoped to the caller's user id.
 */
@Controller('account')
export class AccountController {
  constructor(
    private readonly account: AccountService,
    private readonly rateLimiter: AuthRateLimiter,
  ) {}

  @RequirePermission('read')
  @Get('export')
  async exportData(
    @CurrentAuth() auth: AuthContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.account.exportData(auth);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="nexora-account-export.json"',
    );
    return data;
  }

  @RequirePermission('read')
  @HttpCode(200)
  @Delete()
  async deleteAccount(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    try {
      await this.rateLimiter.assertAccountDeleteAllowed(auth.userId);
    } catch (error) {
      if (error instanceof HttpException) {
        const body = error.getResponse() as { retryAfterSeconds?: number };
        if (body?.retryAfterSeconds) {
          res.setHeader('Retry-After', String(body.retryAfterSeconds));
        }
      }
      throw error;
    }
    const result = await this.account.deleteAccount(auth, dto.password);
    clearRefreshCookie(res);
    return result;
  }
}
