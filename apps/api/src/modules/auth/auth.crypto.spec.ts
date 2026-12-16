import 'reflect-metadata';
import {
  generateRefreshToken,
  getJwtSecret,
  hashPassword,
  hashRefreshToken,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from './auth.crypto';

const SECRET = 'test-secret-that-is-at-least-32-chars-long';

describe('password hashing (scrypt)', () => {
  it('hashes in a self-describing format and verifies', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$[^$]+\$[^$]+$/);
    await expect(
      verifyPassword('correct horse battery staple', hash),
    ).resolves.toBe(true);
    await expect(verifyPassword('wrong password', hash)).resolves.toBe(false);
  });

  it('uses a random salt (same password hashes differently)', async () => {
    const [a, b] = await Promise.all([
      hashPassword('password123'),
      hashPassword('password123'),
    ]);
    expect(a).not.toBe(b);
  });

  it('rejects malformed stored hashes without throwing', async () => {
    await expect(verifyPassword('x', 'not-a-hash')).resolves.toBe(false);
    await expect(
      verifyPassword('x', 'scrypt$999999999$8$1$c2FsdA==$aGFzaA=='),
    ).resolves.toBe(false);
    await expect(verifyPassword('x', '')).resolves.toBe(false);
  });
});

describe('access token (JWT HS256)', () => {
  it('signs and verifies claims with a 15 minute expiry', () => {
    const token = signAccessToken(
      { sub: 'user-1', orgId: 'org-1', role: 'ADMIN' },
      SECRET,
      1_000_000,
    );
    const claims = verifyAccessToken(token, SECRET, 1_000_100);
    expect(claims).toMatchObject({ sub: 'user-1', orgId: 'org-1', role: 'ADMIN' });
    expect(claims!.exp - claims!.iat).toBe(15 * 60);
  });

  it('rejects a tampered payload', () => {
    const token = signAccessToken(
      { sub: 'user-1', orgId: 'org-1', role: 'VIEWER' },
      SECRET,
    );
    const [header, , signature] = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({
        sub: 'user-1',
        orgId: 'org-2',
        role: 'OWNER',
        iat: 0,
        exp: 9999999999,
      }),
    ).toString('base64url');
    expect(
      verifyAccessToken(`${header}.${forgedPayload}.${signature}`, SECRET),
    ).toBeNull();
  });

  it('rejects alg=none and other algorithms (pinned HS256)', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: 'u', orgId: 'o', role: 'OWNER', exp: 9999999999 }),
    ).toString('base64url');
    expect(verifyAccessToken(`${header}.${payload}.`, SECRET)).toBeNull();
    const hs384 = Buffer.from(JSON.stringify({ alg: 'HS384', typ: 'JWT' })).toString('base64url');
    expect(verifyAccessToken(`${hs384}.${payload}.abc`, SECRET)).toBeNull();
  });

  it('rejects expired tokens and wrong secrets', () => {
    const token = signAccessToken(
      { sub: 'user-1', orgId: 'org-1', role: 'MEMBER' },
      SECRET,
      1_000_000,
    );
    expect(verifyAccessToken(token, SECRET, 1_000_000 + 15 * 60 + 1)).toBeNull();
    expect(verifyAccessToken(token, 'another-secret-that-is-long-enough-123')).toBeNull();
    expect(verifyAccessToken('garbage', SECRET)).toBeNull();
  });
});

describe('refresh tokens', () => {
  it('are opaque and only their SHA-256 hash is stored', () => {
    const token = generateRefreshToken();
    expect(token.length).toBeGreaterThanOrEqual(40);
    const hash = hashRefreshToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(token);
    expect(hashRefreshToken(token)).toBe(hash);
    expect(generateRefreshToken()).not.toBe(token);
  });
});

describe('getJwtSecret', () => {
  const original = process.env.JWT_SECRET;
  afterEach(() => {
    if (original === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = original;
  });

  it('fails when missing or shorter than 32 characters', () => {
    delete process.env.JWT_SECRET;
    expect(() => getJwtSecret()).toThrow(/at least 32/);
    process.env.JWT_SECRET = 'short';
    expect(() => getJwtSecret()).toThrow(/at least 32/);
    process.env.JWT_SECRET = SECRET;
    expect(getJwtSecret()).toBe(SECRET);
  });
});
