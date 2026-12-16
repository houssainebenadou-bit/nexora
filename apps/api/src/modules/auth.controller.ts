import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { isOriginAllowed } from './cors';
import { AuthService, SessionResult } from './auth.service';
import { AuthRateLimiter, clientIp } from './auth-rate-limit';
import {
  ForgotPasswordDto,
  LoginDto,
  RegisterDto,
  ResetPasswordDto,
  SwitchOrganizationDto,
  VerifyEmailDto,
} from './auth.dto';
import { AuthContext, CurrentAuth, Public, RequirePermission } from './common';
import { REFRESH_TOKEN_TTL_MS } from './auth.crypto';

export const REFRESH_COOKIE = 'refresh_token';

export function readRefreshCookie(req: Request): string | undefined {
  const header = req.headers?.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === REFRESH_COOKIE) {
      try {
        return decodeURIComponent(rest.join('='));
      } catch {
        return rest.join('=');
      }
    }
  }
  return undefined;
}

function cookieAttributes(maxAgeSeconds: number): string {
  // COOKIE_SECURE=true means the web app is served over HTTPS, possibly
  // cross-site (live demo: web and API on different *.vercel.app
  // subdomains, a public suffix) — the refresh cookie then needs
  // SameSite=None; Secure or the browser will not send it back.
  // Locally (http://localhost) SameSite=Lax is correct and safer.
  // CSRF: refresh/logout additionally check Origin against the CORS
  // allow-list (assertOriginAllowed below); all other endpoints use
  // Bearer tokens, which are not ambient credentials.
  const crossSite = process.env.COOKIE_SECURE === 'true';
  const sameSite = crossSite ? 'None' : 'Lax';
  const secure = crossSite ? '; Secure' : '';
  return `HttpOnly; SameSite=${sameSite}; Path=/api/auth; Max-Age=${maxAgeSeconds}${secure}`;
}

function setRefreshCookie(res: Response, token: string) {
  res.setHeader(
    'Set-Cookie',
    `${REFRESH_COOKIE}=${encodeURIComponent(token)}; ${cookieAttributes(
      Math.floor(REFRESH_TOKEN_TTL_MS / 1000),
    )}`,
  );
}

/** Exported for account deletion (same cookie attributes/path). */
export function clearRefreshCookie(res: Response) {
  res.setHeader('Set-Cookie', `${REFRESH_COOKIE}=; ${cookieAttributes(0)}`);
}

/** Run a rate-limit check, mirroring Retry-After into the header. */
async function assertRateLimit(
  res: Response,
  check: () => Promise<void>,
): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as { retryAfterSeconds?: number };
      if (body?.retryAfterSeconds) {
        res.setHeader('Retry-After', String(body.retryAfterSeconds));
      }
    }
    throw error;
  }
}

/**
 * Cookie-authenticated POSTs (refresh/logout) additionally check the
 * Origin header against the CORS allow-list when present (CSRF defence
 * in depth on top of SameSite=Lax).
 */
function assertOriginAllowed(req: Request) {
  const origin = req.headers?.origin;
  if (origin && !isOriginAllowed(origin)) {
    throw new ForbiddenException('Origin not allowed.');
  }
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly rateLimiter: AuthRateLimiter,
  ) {}

  @Public()
  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await assertRateLimit(res, () =>
      this.rateLimiter.assertRegisterAllowed(clientIp(req), dto.email),
    );
    const session: SessionResult = await this.auth.register(dto);
    setRefreshCookie(res, session.refreshToken);
    return session.body;
  }

  @Public()
  @HttpCode(200)
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ip = clientIp(req);
    await assertRateLimit(res, () => this.rateLimiter.assertLoginAllowed(ip, dto.email));
    const session = await this.auth.login(dto);
    await this.rateLimiter.clearLogin(ip, dto.email);
    setRefreshCookie(res, session.refreshToken);
    return session.body;
  }

  @Public()
  @HttpCode(200)
  @Post('refresh')
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    assertOriginAllowed(req);
    const session = await this.auth.refresh(readRefreshCookie(req));
    setRefreshCookie(res, session.refreshToken);
    return session.body;
  }

  @Public()
  @HttpCode(204)
  @Post('logout')
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    assertOriginAllowed(req);
    await this.auth.logout(readRefreshCookie(req));
    clearRefreshCookie(res);
  }

  @RequirePermission('read')
  @Get('me')
  me(@CurrentAuth() auth: AuthContext) {
    return this.auth.me(auth);
  }

  /**
   * Always 200 with the same generic body, registered email or not
   * (no account enumeration); rate-limited per IP and per email.
   */
  @Public()
  @HttpCode(200)
  @Post('forgot-password')
  async forgotPassword(
    @Body() dto: ForgotPasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await assertRateLimit(res, () =>
      this.rateLimiter.assertForgotPasswordAllowed(clientIp(req), dto.email),
    );
    return this.auth.forgotPassword(dto);
  }

  @Public()
  @HttpCode(200)
  @Post('reset-password')
  async resetPassword(
    @Body() dto: ResetPasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await assertRateLimit(res, () =>
      this.rateLimiter.assertTokenRedemptionAllowed(clientIp(req), 'reset'),
    );
    const result = await this.auth.resetPassword(dto);
    // All refresh tokens were revoked server-side; drop the cookie too.
    clearRefreshCookie(res);
    return result;
  }

  @Public()
  @HttpCode(200)
  @Post('verify-email')
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await assertRateLimit(res, () =>
      this.rateLimiter.assertTokenRedemptionAllowed(clientIp(req), 'verify'),
    );
    return this.auth.verifyEmail(dto);
  }

  @RequirePermission('read')
  @HttpCode(200)
  @Post('resend-verification')
  async resendVerification(
    @CurrentAuth() auth: AuthContext,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await assertRateLimit(res, () =>
      this.rateLimiter.assertResendVerificationAllowed(clientIp(req), auth.userId),
    );
    return this.auth.resendVerification(auth);
  }

  @RequirePermission('read')
  @HttpCode(200)
  @Post('switch-organization')
  async switchOrganization(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: SwitchOrganizationDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const session = await this.auth.switchOrganization(
      auth,
      dto.organizationId,
      readRefreshCookie(req),
    );
    setRefreshCookie(res, session.refreshToken);
    return session.body;
  }
}
