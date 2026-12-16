import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { isOriginAllowed } from './cors';
import { AuthService, SessionResult } from './auth.service';
import { LoginDto, RegisterDto, SwitchOrganizationDto } from './auth.dto';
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

function clearRefreshCookie(res: Response) {
  res.setHeader('Set-Cookie', `${REFRESH_COOKIE}=; ${cookieAttributes(0)}`);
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
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const session: SessionResult = await this.auth.register(dto);
    setRefreshCookie(res, session.refreshToken);
    return session.body;
  }

  @Public()
  @HttpCode(200)
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const session = await this.auth.login(dto);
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
