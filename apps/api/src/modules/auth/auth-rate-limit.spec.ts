import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { createHash } from 'crypto';
import type { Request } from 'express';
import {
  AuthRateLimiter,
  FORGOT_LIMIT_PER_EMAIL,
  LOGIN_LIMIT_PER_EMAIL,
  LOGIN_LIMIT_PER_IP,
  LOGIN_LIMIT_PER_IP_EMAIL,
  REGISTER_LIMIT_PER_EMAIL,
  REGISTER_LIMIT_PER_IP,
  RESEND_LIMIT_PER_USER,
  clientIp,
  rateLimitKey,
} from './auth-rate-limit';
import { AuthController } from './auth.controller';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

function req(headers: Record<string, string> = {}, ip = '203.0.113.7') {
  return { headers, ip, socket: { remoteAddress: ip } } as unknown as Request;
}

/**
 * In-memory stand-in for the AuthRateLimit table: implements the same
 * fixed-window upsert semantics as the SQL in auth-rate-limit.ts
 * (values are [key, windowStart, staleBefore, windowStart]).
 */
function makeFakePrisma() {
  const rows = new Map<string, { count: number; windowStart: Date }>();
  const prisma = {
    rows,
    $queryRaw: jest.fn(
      async (
        _strings: TemplateStringsArray,
        key: string,
        windowStart: Date,
        staleBefore: Date,
      ) => {
        const existing = rows.get(key);
        if (!existing || existing.windowStart <= staleBefore) {
          const row = { count: 1, windowStart };
          rows.set(key, row);
          return [row];
        }
        existing.count += 1;
        return [existing];
      },
    ),
    authRateLimit: {
      deleteMany: jest.fn(async ({ where }: { where: { key: string } }) => {
        const existed = rows.delete(where.key);
        return { count: existed ? 1 : 0 };
      }),
    },
  };
  return prisma;
}

function makeLimiter() {
  const prisma = makeFakePrisma();
  return { limiter: new AuthRateLimiter(prisma as never), prisma };
}

describe('clientIp', () => {
  const originalVercel = process.env.VERCEL;
  const originalTrust = process.env.TRUST_PROXY;
  afterEach(() => {
    if (originalVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = originalVercel;
    if (originalTrust === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = originalTrust;
  });

  it('ignores X-Forwarded-For by default (client-controlled)', () => {
    delete process.env.VERCEL;
    delete process.env.TRUST_PROXY;
    expect(clientIp(req({ 'x-forwarded-for': '198.51.100.9' }))).toBe(
      '203.0.113.7',
    );
  });

  it('uses the first X-Forwarded-For hop on Vercel / TRUST_PROXY', () => {
    process.env.VERCEL = '1';
    expect(
      clientIp(req({ 'x-forwarded-for': '198.51.100.9, 10.0.0.1' })),
    ).toBe('198.51.100.9');
    delete process.env.VERCEL;
    process.env.TRUST_PROXY = 'true';
    expect(clientIp(req({ 'x-forwarded-for': '198.51.100.10' }))).toBe(
      '198.51.100.10',
    );
  });

  it('normalizes IPv4-mapped IPv6 socket addresses', () => {
    delete process.env.VERCEL;
    delete process.env.TRUST_PROXY;
    expect(clientIp(req({}, '::ffff:203.0.113.7'))).toBe('203.0.113.7');
  });
});

describe('AuthRateLimiter (PostgreSQL-backed)', () => {
  it('stores only SHA-256 bucket keys, never raw email/IP', async () => {
    const { limiter, prisma } = makeLimiter();
    await limiter.assertLoginAllowed('203.0.113.7', 'demo@nexora.local');
    const keys = [...prisma.rows.keys()];
    expect(keys).toHaveLength(3);
    for (const key of keys) {
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      expect(key).not.toContain('demo');
      expect(key).not.toContain('203');
    }
    expect(keys).toContain(
      createHash('sha256')
        .update('login:ip-email:203.0.113.7:demo@nexora.local')
        .digest('hex'),
    );
    expect(rateLimitKey('x')).toBe(
      createHash('sha256').update('x').digest('hex'),
    );
  });

  it('login: blocks the 11th attempt for same ip+email (429 + retryAfter)', async () => {
    const { limiter } = makeLimiter();
    for (let i = 0; i < LOGIN_LIMIT_PER_IP_EMAIL; i++) {
      await limiter.assertLoginAllowed('203.0.113.7', 'demo@nexora.local');
    }
    try {
      await limiter.assertLoginAllowed('203.0.113.7', 'demo@nexora.local');
      throw new Error('expected 429');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);
      const body = (error as HttpException).getResponse() as {
        message: string;
        retryAfterSeconds: number;
      };
      expect(body.message).toMatch(/Trop de tentatives/);
      expect(body.message).toMatch(/Too many attempts/);
      expect(body.retryAfterSeconds).toBeGreaterThan(0);
      expect(body.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
    }
    // A different email from the same IP is still allowed.
    await expect(
      limiter.assertLoginAllowed('203.0.113.7', 'other@nexora.local'),
    ).resolves.toBeUndefined();
  });

  it('login: per-IP and per-email caps apply across the other dimension', async () => {
    const { limiter: byIp } = makeLimiter();
    for (let i = 0; i < LOGIN_LIMIT_PER_IP; i++) {
      await byIp.assertLoginAllowed('203.0.113.7', `user${i}@example.com`);
    }
    await expect(
      byIp.assertLoginAllowed('203.0.113.7', 'fresh@example.com'),
    ).rejects.toMatchObject({ status: 429 });

    const { limiter: byEmail } = makeLimiter();
    for (let i = 0; i < LOGIN_LIMIT_PER_EMAIL; i++) {
      await byEmail.assertLoginAllowed(`203.0.113.${i}`, 'victim@example.com');
    }
    await expect(
      byEmail.assertLoginAllowed('198.51.100.1', 'victim@example.com'),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('login: successful login clears the ip+email row', async () => {
    const { limiter, prisma } = makeLimiter();
    for (let i = 0; i < LOGIN_LIMIT_PER_IP_EMAIL; i++) {
      await limiter.assertLoginAllowed('203.0.113.7', 'demo@nexora.local');
    }
    await limiter.clearLogin('203.0.113.7', 'Demo@Nexora.Local');
    expect(prisma.authRateLimit.deleteMany).toHaveBeenCalledWith({
      where: {
        key: rateLimitKey('login:ip-email:203.0.113.7:demo@nexora.local'),
      },
    });
    await expect(
      limiter.assertLoginAllowed('203.0.113.7', 'demo@nexora.local'),
    ).resolves.toBeUndefined();
  });

  it('register: 5/hour per IP, 3/hour per email', async () => {
    const { limiter } = makeLimiter();
    for (let i = 0; i < REGISTER_LIMIT_PER_IP; i++) {
      await limiter.assertRegisterAllowed('203.0.113.7', `new${i}@example.com`);
    }
    await expect(
      limiter.assertRegisterAllowed('203.0.113.7', 'another@example.com'),
    ).rejects.toMatchObject({ status: 429 });

    const { limiter: byEmail } = makeLimiter();
    for (let i = 0; i < REGISTER_LIMIT_PER_EMAIL; i++) {
      await byEmail.assertRegisterAllowed(`203.0.113.${i}`, 'spam@example.com');
    }
    await expect(
      byEmail.assertRegisterAllowed('198.51.100.1', 'spam@example.com'),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('forgot-password and resend-verification are throttled', async () => {
    const { limiter } = makeLimiter();
    for (let i = 0; i < FORGOT_LIMIT_PER_EMAIL; i++) {
      await limiter.assertForgotPasswordAllowed(
        `203.0.113.${i}`,
        'victim@example.com',
      );
    }
    await expect(
      limiter.assertForgotPasswordAllowed('198.51.100.1', 'victim@example.com'),
    ).rejects.toMatchObject({ status: 429 });

    const { limiter: resend } = makeLimiter();
    for (let i = 0; i < RESEND_LIMIT_PER_USER; i++) {
      await resend.assertResendVerificationAllowed('203.0.113.7', 'user-1');
    }
    await expect(
      resend.assertResendVerificationAllowed('203.0.113.7', 'user-1'),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('fixed window resets once the stored window is stale', async () => {
    const { limiter } = makeLimiter();
    const rule = { key: 'k', limit: 2, windowMs: 60_000 };
    await limiter.consume([rule], 0);
    await limiter.consume([rule], 1_000);
    await expect(limiter.consume([rule], 2_000)).rejects.toMatchObject({
      status: 429,
    });
    // Window anchored at t=0; after it expires the counter resets.
    await expect(limiter.consume([rule], 60_001)).resolves.toBeUndefined();
    await expect(limiter.consume([rule], 61_000)).resolves.toBeUndefined();
    await expect(limiter.consume([rule], 62_000)).rejects.toMatchObject({
      status: 429,
    });
  });

  it('fails closed with 503 when the counter store is unavailable', async () => {
    const prisma = makeFakePrisma();
    prisma.$queryRaw.mockRejectedValue(new Error('connection refused'));
    const limiter = new AuthRateLimiter(prisma as never);
    await expect(
      limiter.assertLoginAllowed('203.0.113.7', 'demo@nexora.local'),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('clearLogin is best-effort and never throws', async () => {
    const prisma = makeFakePrisma();
    prisma.authRateLimit.deleteMany.mockRejectedValue(new Error('down'));
    const limiter = new AuthRateLimiter(prisma as never);
    await expect(
      limiter.clearLogin('203.0.113.7', 'demo@nexora.local'),
    ).resolves.toBeUndefined();
  });
});

describe('AuthController rate limiting', () => {
  function makeController() {
    const session = { refreshToken: 'rt', body: { ok: true } };
    const auth = {
      login: jest.fn().mockResolvedValue(session),
      register: jest.fn().mockResolvedValue(session),
    };
    const { limiter } = makeLimiter();
    const controller = new AuthController(auth as never, limiter);
    const headers: Record<string, string> = {};
    const res = {
      setHeader: (name: string, value: string) => {
        headers[name] = value;
      },
    };
    return { auth, controller, res: res as never, headers };
  }

  it('demo login flow unaffected, then 429 with Retry-After after 10 failures', async () => {
    const { auth, controller, res, headers } = makeController();
    auth.login.mockRejectedValue(new Error('bad credentials'));
    const dto = { email: 'demo@nexora.local', password: 'wrong' };
    for (let i = 0; i < LOGIN_LIMIT_PER_IP_EMAIL; i++) {
      await expect(controller.login(dto as never, req(), res)).rejects.toThrow(
        'bad credentials',
      );
    }
    await expect(controller.login(dto as never, req(), res)).rejects.toMatchObject({
      status: 429,
    });
    expect(headers['Retry-After']).toBeDefined();
    expect(auth.login).toHaveBeenCalledTimes(LOGIN_LIMIT_PER_IP_EMAIL);
  });

  it('successful login resets the counter', async () => {
    const { controller, res } = makeController();
    const dto = { email: 'demo@nexora.local', password: 'Demo1234!' };
    for (let i = 0; i < LOGIN_LIMIT_PER_IP_EMAIL + 5; i++) {
      await expect(controller.login(dto as never, req(), res)).resolves.toEqual({
        ok: true,
      });
    }
  });

  it('register blocks the 6th account from one IP in an hour', async () => {
    const { auth, controller, res } = makeController();
    for (let i = 0; i < REGISTER_LIMIT_PER_IP; i++) {
      await controller.register(
        {
          fullName: 'Test User',
          email: `new${i}@example.com`,
          password: 'password123',
          organizationName: 'Org',
        } as never,
        req(),
        res,
      );
    }
    await expect(
      controller.register(
        {
          fullName: 'Test User',
          email: 'another@example.com',
          password: 'password123',
          organizationName: 'Org',
        } as never,
        req(),
        res,
      ),
    ).rejects.toMatchObject({ status: 429 });
    expect(auth.register).toHaveBeenCalledTimes(REGISTER_LIMIT_PER_IP);
  });
});
