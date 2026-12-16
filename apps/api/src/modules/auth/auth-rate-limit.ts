import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Rate limiting for the public auth endpoints (login, register,
 * forgot/reset password, email verification, account deletion).
 *
 * Counters live in PostgreSQL (AuthRateLimit), shared across API
 * instances — the previous in-memory version gave every serverless
 * instance its own counters. Each bucket is one row keyed by the
 * SHA-256 of the bucket name, so no raw email/IP is stored.
 *
 * Semantics: fixed window anchored at the first hit of the window
 * (same approach as the AI copilot limiter). One atomic upsert
 * increments the counter, resetting it when the stored window is
 * stale, so concurrent requests cannot race past the limit. A burst
 * straddling a window boundary can briefly reach 2x the limit;
 * acceptable for an abuse guard. Blocked attempts are counted too
 * (they do not extend the window).
 *
 * Fails CLOSED: if the counter cannot be read/written the request is
 * rejected with 503, like the AI limiter — never let credential
 * stuffing through uncounted because the store hiccuped.
 *
 * Client IP: `X-Forwarded-For` is only trusted when a known proxy is
 * in front — on Vercel (`VERCEL` env is set by the platform, which
 * overwrites/appends the header itself) or when the operator opts in
 * with TRUST_PROXY=true behind their own reverse proxy. Otherwise the
 * header is client-controlled and trusting it would let an attacker
 * mint a fresh identity per request, so the socket address is used.
 */

export const LOGIN_LIMIT_PER_IP_EMAIL = 10;
export const LOGIN_LIMIT_PER_IP = 30;
export const LOGIN_LIMIT_PER_EMAIL = 20;
export const LOGIN_WINDOW_MS = 15 * 60_000;
export const REGISTER_LIMIT_PER_IP = 5;
export const REGISTER_LIMIT_PER_EMAIL = 3;
export const REGISTER_WINDOW_MS = 60 * 60_000;
export const FORGOT_LIMIT_PER_IP = 10;
export const FORGOT_LIMIT_PER_EMAIL = 3;
export const FORGOT_WINDOW_MS = 60 * 60_000;
export const TOKEN_LIMIT_PER_IP = 30;
export const TOKEN_WINDOW_MS = 60 * 60_000;
export const RESEND_LIMIT_PER_USER = 3;
export const RESEND_LIMIT_PER_IP = 10;
export const RESEND_WINDOW_MS = 60 * 60_000;
export const ACCOUNT_DELETE_LIMIT_PER_USER = 5;
export const ACCOUNT_DELETE_WINDOW_MS = 60 * 60_000;

export const RATE_LIMIT_MESSAGE =
  'Trop de tentatives. Réessayez dans quelques minutes. / ' +
  'Too many attempts. Please try again in a few minutes.';

export const RATE_LIMIT_UNAVAILABLE_MESSAGE =
  'Service temporairement indisponible. Réessayez dans un instant. / ' +
  'Temporarily unavailable. Please try again shortly.';

interface Rule {
  key: string;
  limit: number;
  windowMs: number;
}

export function clientIp(req: Request): string {
  const trustProxy =
    process.env.TRUST_PROXY === 'true' || Boolean(process.env.VERCEL);
  if (trustProxy) {
    const forwarded = req.headers?.['x-forwarded-for'];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)
      ?.split(',')[0]
      ?.trim();
    if (first) return normalizeIp(first);
  }
  const socketIp =
    (req as { ip?: string }).ip ?? req.socket?.remoteAddress ?? 'unknown';
  return normalizeIp(socketIp);
}

function normalizeIp(ip: string): string {
  const trimmed = ip.trim().toLowerCase();
  // IPv4-mapped IPv6 from dual-stack sockets.
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

/** Stored row key: SHA-256 hex of the bucket name (no raw email/IP). */
export function rateLimitKey(bucket: string): string {
  return createHash('sha256').update(bucket).digest('hex');
}

@Injectable()
export class AuthRateLimiter {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Record one attempt against every rule; throw 429 (with
   * Retry-After seconds in the body) when any rule is exhausted, or
   * 503 when the counter store is unavailable (fail closed).
   */
  async consume(rules: Rule[], now = Date.now()): Promise<void> {
    let retryAfterMs = 0;
    for (const rule of rules) {
      const row = await this.increment(rule, now);
      if (row.count > rule.limit) {
        retryAfterMs = Math.max(
          retryAfterMs,
          row.windowStart.getTime() + rule.windowMs - now,
        );
      }
    }
    if (retryAfterMs > 0) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: RATE_LIMIT_MESSAGE,
          retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * Atomic fixed-window increment: insert count=1, or on conflict
   * reset to 1 with a fresh window when the stored window is stale,
   * else increment. Returns the post-increment row.
   */
  private async increment(
    rule: Rule,
    now: number,
  ): Promise<{ count: number; windowStart: Date }> {
    const key = rateLimitKey(rule.key);
    const windowStart = new Date(now);
    const staleBefore = new Date(now - rule.windowMs);
    let rows: { count: number; windowStart: Date }[];
    try {
      rows = await this.prisma.$queryRaw<
        { count: number; windowStart: Date }[]
      >`
        INSERT INTO "AuthRateLimit" ("key", "windowStart", "count", "updatedAt")
        VALUES (${key}, ${windowStart}, 1, NOW())
        ON CONFLICT ("key") DO UPDATE SET
          "count" = CASE
            WHEN "AuthRateLimit"."windowStart" <= ${staleBefore} THEN 1
            ELSE "AuthRateLimit"."count" + 1
          END,
          "windowStart" = CASE
            WHEN "AuthRateLimit"."windowStart" <= ${staleBefore} THEN ${windowStart}
            ELSE "AuthRateLimit"."windowStart"
          END,
          "updatedAt" = NOW()
        RETURNING "count", "windowStart"`;
    } catch {
      throw new HttpException(
        RATE_LIMIT_UNAVAILABLE_MESSAGE,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    const row = rows[0];
    if (!row) {
      throw new HttpException(
        RATE_LIMIT_UNAVAILABLE_MESSAGE,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return {
      count: row.count,
      windowStart:
        row.windowStart instanceof Date
          ? row.windowStart
          : new Date(row.windowStart),
    };
  }

  /** Forget a bucket (e.g. ip+email after a successful login). */
  async reset(bucket: string): Promise<void> {
    await this.prisma.authRateLimit.deleteMany({
      where: { key: rateLimitKey(bucket) },
    });
  }

  async assertLoginAllowed(ip: string, email: string): Promise<void> {
    const normalizedEmail = email.trim().toLowerCase();
    await this.consume([
      {
        key: loginIpEmailKey(ip, normalizedEmail),
        limit: LOGIN_LIMIT_PER_IP_EMAIL,
        windowMs: LOGIN_WINDOW_MS,
      },
      { key: `login:ip:${ip}`, limit: LOGIN_LIMIT_PER_IP, windowMs: LOGIN_WINDOW_MS },
      {
        key: `login:email:${normalizedEmail}`,
        limit: LOGIN_LIMIT_PER_EMAIL,
        windowMs: LOGIN_WINDOW_MS,
      },
    ]);
  }

  async assertRegisterAllowed(ip: string, email: string): Promise<void> {
    const normalizedEmail = email.trim().toLowerCase();
    await this.consume([
      {
        key: `register:ip:${ip}`,
        limit: REGISTER_LIMIT_PER_IP,
        windowMs: REGISTER_WINDOW_MS,
      },
      {
        key: `register:email:${normalizedEmail}`,
        limit: REGISTER_LIMIT_PER_EMAIL,
        windowMs: REGISTER_WINDOW_MS,
      },
    ]);
  }

  /** Forgot-password: mail-bombing / enumeration throttle. */
  async assertForgotPasswordAllowed(ip: string, email: string): Promise<void> {
    const normalizedEmail = email.trim().toLowerCase();
    await this.consume([
      {
        key: `forgot:ip:${ip}`,
        limit: FORGOT_LIMIT_PER_IP,
        windowMs: FORGOT_WINDOW_MS,
      },
      {
        key: `forgot:email:${normalizedEmail}`,
        limit: FORGOT_LIMIT_PER_EMAIL,
        windowMs: FORGOT_WINDOW_MS,
      },
    ]);
  }

  /** Token redemption (reset/verify): guessing throttle per IP. */
  async assertTokenRedemptionAllowed(
    ip: string,
    purpose: 'reset' | 'verify',
  ): Promise<void> {
    await this.consume([
      {
        key: `${purpose}:ip:${ip}`,
        limit: TOKEN_LIMIT_PER_IP,
        windowMs: TOKEN_WINDOW_MS,
      },
    ]);
  }

  async assertResendVerificationAllowed(
    ip: string,
    userId: string,
  ): Promise<void> {
    await this.consume([
      {
        key: `resend-verification:user:${userId}`,
        limit: RESEND_LIMIT_PER_USER,
        windowMs: RESEND_WINDOW_MS,
      },
      {
        key: `resend-verification:ip:${ip}`,
        limit: RESEND_LIMIT_PER_IP,
        windowMs: RESEND_WINDOW_MS,
      },
    ]);
  }

  /** Password-confirmed account deletion: guessing throttle per user. */
  async assertAccountDeleteAllowed(userId: string): Promise<void> {
    await this.consume([
      {
        key: `account-delete:user:${userId}`,
        limit: ACCOUNT_DELETE_LIMIT_PER_USER,
        windowMs: ACCOUNT_DELETE_WINDOW_MS,
      },
    ]);
  }

  /**
   * A successful login clears the ip+email counter (typos forgiven).
   * Best-effort: the login already succeeded against the same
   * database, so a failure here must not fail the login.
   */
  async clearLogin(ip: string, email: string): Promise<void> {
    try {
      await this.reset(loginIpEmailKey(ip, email.trim().toLowerCase()));
    } catch {
      // see doc comment
    }
  }
}

function loginIpEmailKey(ip: string, email: string): string {
  return `login:ip-email:${ip}:${email}`;
}
