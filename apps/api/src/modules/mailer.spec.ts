import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createServer, type Server, type Socket } from 'net';
import {
  MailerService,
  appBaseUrl,
  bareAddress,
  buildMessage,
  dotStuff,
  ehloHostname,
  encodeHeader,
  smtpConfigFromEnv,
} from './mailer';

const ENV_KEYS = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_FROM',
  'SMTP_SECURE',
  'SMTP_STARTTLS',
  'APP_BASE_URL',
  'NODE_ENV',
] as const;

describe('mailer config / message building', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });
  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    jest.restoreAllMocks();
  });

  it('is unconfigured without SMTP_HOST; defaults port/from/secure', () => {
    expect(smtpConfigFromEnv()).toBeNull();
    process.env.SMTP_HOST = 'smtp.example.com';
    expect(smtpConfigFromEnv()).toMatchObject({
      host: 'smtp.example.com',
      port: 587,
      from: 'no-reply@nexora.local',
      secure: false,
      startTls: true,
    });
    process.env.SMTP_PORT = '465';
    process.env.SMTP_USER = 'mailer@example.com';
    expect(smtpConfigFromEnv()).toMatchObject({
      port: 465,
      secure: true,
      from: 'mailer@example.com',
    });
    process.env.SMTP_FROM = 'NEXORA <no-reply@example.com>';
    expect(smtpConfigFromEnv()?.from).toBe('NEXORA <no-reply@example.com>');
  });

  it('builds links from APP_BASE_URL (trailing slash trimmed)', () => {
    const mailer = new MailerService();
    expect(mailer.buildLink('resetToken', 'abc')).toBe(
      'http://localhost:3000/?resetToken=abc',
    );
    process.env.APP_BASE_URL = 'https://nexora.example.com/';
    expect(appBaseUrl()).toBe('https://nexora.example.com');
    expect(mailer.buildLink('verifyToken', 'a b')).toBe(
      'https://nexora.example.com/?verifyToken=a%20b',
    );
  });

  it('encodes non-ASCII subjects and base64 body; dot-stuffs DATA', () => {
    expect(encodeHeader('Plain subject')).toBe('Plain subject');
    expect(encodeHeader('Vérifiez')).toMatch(/^=\?UTF-8\?B\?.+\?=$/);
    expect(bareAddress('NEXORA <no-reply@example.com>')).toBe(
      'no-reply@example.com',
    );
    const message = buildMessage(
      { from: 'no-reply@example.com' },
      { to: 'sara@example.com', subject: 'Vérifiez', text: 'Bonjour\n.ligne' },
      new Date('2026-12-16T00:00:00Z'),
    );
    expect(message).toContain('From: no-reply@example.com');
    expect(message).toContain('Content-Transfer-Encoding: base64');
    const body = message.split('\r\n\r\n')[1].replace(/\r\n/g, '');
    expect(Buffer.from(body, 'base64').toString('utf8')).toBe(
      'Bonjour\n.ligne',
    );
    expect(dotStuff('a\r\n.b\r\n..c')).toBe('a\r\n..b\r\n...c');
    expect(message).toMatch(/Message-ID: <[^>]+@example\.com>/);
  });

  it('EHLO hostname prefers the public APP_BASE_URL host; SMTP_PASS is trimmed', () => {
    expect(ehloHostname({})).toBe('nexora.local');
    expect(
      ehloHostname({ APP_BASE_URL: 'https://nexora-demo-omega.vercel.app' }),
    ).toBe('nexora-demo-omega.vercel.app');
    expect(ehloHostname({ APP_BASE_URL: 'http://localhost:3000' })).toBe(
      'nexora.local',
    );
    process.env.SMTP_HOST = 'smtp-relay.brevo.com';
    process.env.SMTP_PASS = '  brevo-key\n';
    expect(smtpConfigFromEnv()?.pass).toBe('brevo-key');
  });

  it('unconfigured: resolves not_configured, dev log has link, prod log never does', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const mailer = new MailerService();

    process.env.NODE_ENV = 'development';
    await expect(mailer.sendPasswordReset('sara@example.com', 'secret-token'))
      .resolves.toEqual({ delivered: false, reason: 'not_configured' });
    const devLog = String(warn.mock.calls[0][0]);
    expect(devLog).toContain('mail.not_delivered');
    expect(devLog).toContain('resetToken=secret-token');

    warn.mockClear();
    process.env.NODE_ENV = 'production';
    await mailer.sendPasswordReset('sara@example.com', 'secret-token');
    const prodLog = String(warn.mock.calls[0][0]);
    expect(prodLog).toContain('mail.not_delivered');
    expect(prodLog).not.toContain('secret-token');
    expect(prodLog).not.toContain('resetToken');
  });
});

describe('mailer SMTP conversation (local server)', () => {
  const saved: Record<string, string | undefined> = {};
  let server: Server;
  let received: string[] = [];

  beforeEach(async () => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    received = [];
    server = createServer((socket: Socket) => {
      socket.setEncoding('utf8');
      socket.write('220 fake.smtp ESMTP\r\n');
      let buffer = '';
      let inData = false;
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        let index: number;
        while ((index = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          received.push(line);
          if (inData) {
            if (line === '.') {
              inData = false;
              socket.write('250 queued\r\n');
            }
            continue;
          }
          if (line.startsWith('EHLO')) {
            socket.write('250-fake.smtp\r\n250 AUTH LOGIN\r\n');
          } else if (line === 'AUTH LOGIN') {
            socket.write('334 VXNlcm5hbWU6\r\n');
          } else if (
            line === Buffer.from('mailer@example.com').toString('base64')
          ) {
            socket.write('334 UGFzc3dvcmQ6\r\n');
          } else if (line === Buffer.from('smtp-pass').toString('base64')) {
            socket.write('235 authenticated\r\n');
          } else if (line.startsWith('MAIL FROM:')) {
            socket.write('250 ok\r\n');
          } else if (line.startsWith('RCPT TO:')) {
            socket.write('250 ok\r\n');
          } else if (line === 'DATA') {
            inData = true;
            socket.write('354 end with .\r\n');
          } else if (line === 'QUIT') {
            socket.write('221 bye\r\n');
            socket.end();
          } else {
            socket.write('502 unknown\r\n');
          }
        }
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(address.port);
    process.env.SMTP_USER = 'mailer@example.com';
    process.env.SMTP_PASS = 'smtp-pass';
    process.env.SMTP_FROM = 'NEXORA <no-reply@example.com>';
    process.env.APP_BASE_URL = 'https://nexora.example.com';
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    jest.restoreAllMocks();
  });

  it('sends a verification email with AUTH LOGIN and the token link', async () => {
    const mailer = new MailerService();
    await expect(
      mailer.sendEmailVerification('sara@example.com', 'verify-token-123'),
    ).resolves.toEqual({ delivered: true });

    const transcript = received.join('\n');
    expect(transcript).toContain('MAIL FROM:<no-reply@example.com>');
    expect(transcript).toContain('RCPT TO:<sara@example.com>');
    expect(transcript).toContain('Subject: =?UTF-8?B?');
    // Body is base64; decode the DATA payload lines.
    const dataStart = received.indexOf('DATA');
    const payload = received.slice(dataStart + 1, -2); // drop '.' and QUIT
    const body = payload
      .slice(payload.indexOf('') + 1)
      .join('')
      .trim();
    const text = Buffer.from(body, 'base64').toString('utf8');
    expect(text).toContain(
      'https://nexora.example.com/?verifyToken=verify-token-123',
    );
    expect(text).toContain('24 heures');
  });

  it('send failure resolves send_failed and logs without the token', async () => {
    process.env.SMTP_PORT = '1'; // nothing listening
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const mailer = new MailerService();
    await expect(
      mailer.sendPasswordReset('sara@example.com', 'secret-token'),
    ).resolves.toEqual({ delivered: false, reason: 'send_failed' });
    const log = String(warn.mock.calls[0][0]);
    expect(log).toContain('mail.send_failed');
    expect(log).not.toContain('secret-token');
  });
});
