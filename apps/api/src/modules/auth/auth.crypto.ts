import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from 'crypto';
import { promisify } from 'util';
import type { Role } from '../common/common';

/**
 * Password hashing, access tokens and refresh tokens built only on Node
 * crypto (no extra dependencies):
 * - passwords: scrypt, self-describing format
 *   `scrypt$N$r$p$<salt b64>$<hash b64>`
 * - access token: JWT HS256, algorithm pinned on verify, 15 min expiry
 * - refresh token: opaque random value, only its SHA-256 is stored
 */

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, saltBytes: 16 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT.saltBytes);
  const hash = await scryptAsync(password, salt, SCRYPT.keylen, SCRYPT);
  return [
    'scrypt',
    SCRYPT.N,
    SCRYPT.r,
    SCRYPT.p,
    salt.toString('base64'),
    hash.toString('base64'),
  ].join('$');
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  try {
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    // Bound parameters so a corrupted/hostile stored hash cannot make
    // verification allocate unbounded memory.
    if (
      !Number.isInteger(N) || N < 1024 || N > 1_048_576 ||
      !Number.isInteger(r) || r < 1 || r > 32 ||
      !Number.isInteger(p) || p < 1 || p > 16
    ) {
      return false;
    }
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    if (salt.length === 0 || expected.length === 0 || expected.length > 256) {
      return false;
    }
    const actual = await scryptAsync(password, salt, expected.length, {
      N,
      r,
      p,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

let dummyHash: string | null = null;
/**
 * A real scrypt hash of a throwaway password, verified against when the
 * login email does not exist so response timing does not reveal which
 * emails are registered.
 */
export function getDummyPasswordHash(): string {
  if (!dummyHash) {
    const salt = randomBytes(SCRYPT.saltBytes);
    const hash = scryptSync('nexora-dummy-password', salt, SCRYPT.keylen, {
      N: SCRYPT.N,
      r: SCRYPT.r,
      p: SCRYPT.p,
    });
    dummyHash = [
      'scrypt',
      SCRYPT.N,
      SCRYPT.r,
      SCRYPT.p,
      salt.toString('base64'),
      hash.toString('base64'),
    ].join('$');
  }
  return dummyHash;
}

/** JWT secret from env; startup must fail when missing/too short. */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET ?? '';
  if (secret.length < 32) {
    throw new Error(
      'JWT_SECRET environment variable is required and must be at least 32 characters.',
    );
  }
  return secret;
}

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

export interface AccessTokenClaims {
  sub: string;
  orgId: string;
  role: Role;
  iat: number;
  exp: number;
}

function base64UrlEncode(data: string | Buffer): string {
  return Buffer.from(data).toString('base64url');
}

export function signAccessToken(
  claims: { sub: string; orgId: string; role: Role },
  secret: string = getJwtSecret(),
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload: AccessTokenClaims = {
    ...claims,
    iat: nowSeconds,
    exp: nowSeconds + ACCESS_TOKEN_TTL_SECONDS,
  };
  const body = base64UrlEncode(JSON.stringify(payload));
  const signature = createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

/**
 * Verify an HS256 access token. The algorithm is pinned: any header
 * other than alg=HS256 (including "none") is rejected before the
 * signature is even computed. Returns null on any failure.
 */
export function verifyAccessToken(
  token: string,
  secret: string = getJwtSecret(),
  nowSeconds: number = Math.floor(Date.now() / 1000),
): AccessTokenClaims | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerPart, bodyPart, signaturePart] = parts;

    const header = JSON.parse(
      Buffer.from(headerPart, 'base64url').toString('utf8'),
    ) as { alg?: unknown; typ?: unknown };
    if (header.alg !== 'HS256') return null;

    const expected = createHmac('sha256', secret)
      .update(`${headerPart}.${bodyPart}`)
      .digest();
    const actual = Buffer.from(signaturePart, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return null;
    }

    const payload = JSON.parse(
      Buffer.from(bodyPart, 'base64url').toString('utf8'),
    ) as Partial<AccessTokenClaims>;
    if (
      typeof payload.sub !== 'string' || !payload.sub ||
      typeof payload.orgId !== 'string' || !payload.orgId ||
      typeof payload.role !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSeconds
    ) {
      return null;
    }
    return payload as AccessTokenClaims;
  } catch {
    return null;
  }
}

export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Absolute cap on a refresh-session chain: rotation slides the
 * 30-day token TTL, but no chain may live past 90 days from the
 * login that started it (the chain origin is found by walking
 * replacedById links backwards). After that the user must sign in
 * again with their password.
 */
export const REFRESH_SESSION_ABSOLUTE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
