import { Injectable, Logger } from '@nestjs/common';
import { connect as netConnect, type Socket } from 'net';
import { connect as tlsConnect } from 'tls';

/**
 * Transactional email (password reset / email verification).
 *
 * No mail library is in the API dependencies, so this is a minimal
 * SMTP client on Node net/tls: EHLO, STARTTLS upgrade when advertised
 * (unless SMTP_STARTTLS=false), AUTH LOGIN when credentials are set,
 * one text/plain UTF-8 message per connection. That covers the usual
 * providers (port 587 STARTTLS, port 465 implicit TLS via
 * SMTP_SECURE=true or port 465). It is deliberately small — no
 * attachments, no HTML, no connection pooling.
 *
 * Configuration (env):
 *   SMTP_HOST     required to actually send
 *   SMTP_PORT     default 587
 *   SMTP_USER / SMTP_PASS   optional AUTH LOGIN credentials
 *   SMTP_FROM     default SMTP_USER, else no-reply@nexora.local
 *   SMTP_SECURE   "true" for implicit TLS (default: port === 465)
 *   APP_BASE_URL  web app origin used in links,
 *                 default http://localhost:3000
 *
 * Honest fallback: when SMTP_HOST is not configured (or sending
 * fails) sendMail resolves { delivered: false } instead of throwing,
 * so register/forgot-password never break because of mail. A
 * structured warning is logged; outside production it includes the
 * action link so a developer can complete the flow locally. In
 * production the token/link is NEVER logged.
 */

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** Action link (contains a secret token): dev-log only, see above. */
  link?: string;
}

export interface MailResult {
  delivered: boolean;
  reason?: 'not_configured' | 'send_failed';
}

export interface SmtpConfig {
  host: string;
  port: number;
  user?: string;
  pass?: string;
  from: string;
  secure: boolean;
  startTls: boolean;
}

const SMTP_TIMEOUT_MS = 10_000;

export function smtpConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim();
  if (!host) return null;
  const port = Number(env.SMTP_PORT ?? 587) || 587;
  const user = env.SMTP_USER?.trim() || undefined;
  return {
    host,
    port,
    user,
    // Trimmed: a key pasted into a dashboard env field often picks
    // up a trailing newline/space, which AUTH would reject.
    pass: env.SMTP_PASS?.trim() || undefined,
    from: env.SMTP_FROM?.trim() || user || 'no-reply@nexora.local',
    secure: env.SMTP_SECURE === 'true' || port === 465,
    startTls: env.SMTP_STARTTLS !== 'false',
  };
}

export function appBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.APP_BASE_URL?.trim() || 'http://localhost:3000').replace(
    /\/+$/,
    '',
  );
}

/** RFC 2047 encoded-word for non-ASCII header values (subjects). */
export function encodeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

/**
 * EHLO identity. Some relays (Brevo included) are stricter about
 * non-FQDN greetings, so prefer the public web hostname from
 * APP_BASE_URL; fall back to a local name for dev.
 */
export function ehloHostname(env: NodeJS.ProcessEnv = process.env): string {
  try {
    const host = new URL(appBaseUrl(env)).hostname;
    if (host.includes('.') && host !== 'localhost') return host;
  } catch {
    // malformed APP_BASE_URL — fall through
  }
  return 'nexora.local';
}

/** Extract the bare address from `Name <addr>` or a plain address. */
export function bareAddress(value: string): string {
  const match = value.match(/<([^>]+)>/);
  return (match ? match[1] : value).trim();
}

export function buildMessage(
  config: Pick<SmtpConfig, 'from'>,
  message: MailMessage,
  date: Date = new Date(),
): string {
  const body = Buffer.from(message.text, 'utf8')
    .toString('base64')
    .replace(/.{76}/g, '$&\r\n');
  const fromDomain = bareAddress(config.from).split('@')[1] || 'nexora.local';
  const messageId = `<${date.getTime()}.${Math.random()
    .toString(36)
    .slice(2, 12)}@${fromDomain}>`;
  return [
    `From: ${config.from}`,
    `To: ${message.to}`,
    `Subject: ${encodeHeader(message.subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    body,
    '',
  ].join('\r\n');
}

/** Dot-stuffing for the SMTP DATA phase (lines starting with '.'). */
export function dotStuff(payload: string): string {
  return payload.replace(/\r\n\./g, '\r\n..');
}

interface SmtpReply {
  code: number;
  lines: string[];
}

/** Minimal line-buffered SMTP conversation over one socket. */
class SmtpSession {
  private buffer = '';
  private waiters: {
    resolve: (reply: SmtpReply) => void;
    reject: (error: Error) => void;
  }[] = [];
  private pending: string[] = [];
  /** Completed replies that arrived before readReply() was called. */
  private ready: SmtpReply[] = [];
  private failure: Error | null = null;

  constructor(private socket: Socket) {
    this.attach(socket);
  }

  private attach(socket: Socket): void {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.setTimeout(SMTP_TIMEOUT_MS);
    socket.on('data', (chunk: string) => this.onData(chunk));
    socket.on('timeout', () => this.fail(new Error('SMTP timeout')));
    socket.on('error', (error) => this.fail(error));
    socket.on('close', () => {
      if (this.waiters.length > 0) this.fail(new Error('SMTP connection closed'));
    });
  }

  private fail(error: Error): void {
    if (!this.failure) this.failure = error;
    const waiters = this.waiters.splice(0);
    for (const waiter of waiters) waiter.reject(this.failure);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index: number;
    while ((index = this.buffer.indexOf('\r\n')) >= 0) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 2);
      this.pending.push(line);
      // Final line of a reply: "250 text" (continuations are "250-text").
      if (/^\d{3}( |$)/.test(line)) {
        const lines = this.pending.splice(0);
        const reply: SmtpReply = {
          code: Number(line.slice(0, 3)),
          lines,
        };
        const waiter = this.waiters.shift();
        if (waiter) waiter.resolve(reply);
        else this.ready.push(reply);
      }
    }
  }

  readReply(): Promise<SmtpReply> {
    const queued = this.ready.shift();
    if (queued) return Promise.resolve(queued);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  async command(
    line: string,
    expected: number[],
  ): Promise<SmtpReply> {
    this.socket.write(`${line}\r\n`);
    const reply = await this.readReply();
    if (!expected.includes(reply.code)) {
      throw new Error(
        `SMTP command failed (${reply.code}): ${line.split(' ')[0]}`,
      );
    }
    return reply;
  }

  /** Replace the plain socket with a TLS one (STARTTLS upgrade). */
  async upgradeToTls(host: string): Promise<void> {
    const plain = this.socket;
    plain.removeAllListeners('data');
    plain.removeAllListeners('timeout');
    plain.removeAllListeners('error');
    plain.removeAllListeners('close');
    this.buffer = '';
    this.pending = [];
    this.ready = [];
    const secureSocket = tlsConnect({
      socket: plain,
      servername: host,
    }) as Socket;
    await new Promise<void>((resolve, reject) => {
      secureSocket.once('secureConnect', resolve);
      secureSocket.once('error', reject);
    });
    this.attach(secureSocket);
  }

  writeRaw(payload: string): void {
    this.socket.write(payload);
  }

  close(): void {
    try {
      this.socket.end();
    } catch {
      // already gone
    }
  }
}

function openSocket(config: SmtpConfig): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = config.secure
      ? (tlsConnect({
          host: config.host,
          port: config.port,
          servername: config.host,
        }) as Socket)
      : netConnect({ host: config.host, port: config.port });
    const onError = (error: Error) => reject(error);
    socket.once('error', onError);
    socket.once(config.secure ? 'secureConnect' : 'connect', () => {
      socket.removeListener('error', onError);
      resolve(socket);
    });
    socket.setTimeout(SMTP_TIMEOUT_MS, () => {
      socket.destroy();
      reject(new Error('SMTP connection timeout'));
    });
  });
}

async function smtpSend(
  config: SmtpConfig,
  message: MailMessage,
): Promise<void> {
  const socket = await openSocket(config);
  const session = new SmtpSession(socket);
  try {
    const greeting = await session.readReply();
    if (greeting.code !== 220) {
      throw new Error(`SMTP greeting failed (${greeting.code})`);
    }
    const ehloName = ehloHostname();
    let ehlo = await session.command(`EHLO ${ehloName}`, [250]);
    const advertisesStartTls = ehlo.lines.some((line) =>
      /STARTTLS/i.test(line),
    );
    if (!config.secure && config.startTls && advertisesStartTls) {
      await session.command('STARTTLS', [220]);
      await session.upgradeToTls(config.host);
      ehlo = await session.command(`EHLO ${ehloName}`, [250]);
    } else if (
      !config.secure &&
      config.startTls &&
      config.user &&
      config.pass &&
      !['127.0.0.1', 'localhost', '::1'].includes(config.host)
    ) {
      // Never send AUTH credentials in plaintext to a remote relay
      // that did not offer STARTTLS (e.g. Brevo on 587 always does).
      throw new Error('SMTP STARTTLS not advertised by server');
    }
    if (config.user && config.pass) {
      await session.command('AUTH LOGIN', [334]);
      await session.command(
        Buffer.from(config.user, 'utf8').toString('base64'),
        [334],
      );
      await session.command(
        Buffer.from(config.pass, 'utf8').toString('base64'),
        [235],
      );
    }
    await session.command(`MAIL FROM:<${bareAddress(config.from)}>`, [250]);
    await session.command(`RCPT TO:<${bareAddress(message.to)}>`, [250, 251]);
    await session.command('DATA', [354]);
    session.writeRaw(`${dotStuff(buildMessage(config, message))}\r\n.\r\n`);
    const accepted = await session.readReply();
    if (accepted.code !== 250) {
      throw new Error(`SMTP DATA failed (${accepted.code})`);
    }
    await session.command('QUIT', [221]).catch(() => undefined);
  } finally {
    session.close();
  }
}

@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);

  /** True when SMTP_HOST is set (mail will actually be attempted). */
  isConfigured(): boolean {
    return smtpConfigFromEnv() !== null;
  }

  /** Web link carrying an auth token, e.g. /?resetToken=… */
  buildLink(param: 'resetToken' | 'verifyToken', rawToken: string): string {
    return `${appBaseUrl()}/?${param}=${encodeURIComponent(rawToken)}`;
  }

  async sendMail(message: MailMessage): Promise<MailResult> {
    const config = smtpConfigFromEnv();
    if (!config) {
      this.logUndelivered('not_configured', message);
      return { delivered: false, reason: 'not_configured' };
    }
    try {
      await smtpSend(config, message);
      return { delivered: true };
    } catch (error) {
      // Never log the message/link: it carries a secret token.
      this.logger.warn(
        JSON.stringify({
          event: 'mail.send_failed',
          to: message.to,
          subject: message.subject,
          error: error instanceof Error ? error.message : 'unknown',
        }),
      );
      return { delivered: false, reason: 'send_failed' };
    }
  }

  private logUndelivered(reason: string, message: MailMessage): void {
    const production = process.env.NODE_ENV === 'production';
    this.logger.warn(
      JSON.stringify({
        event: 'mail.not_delivered',
        reason,
        to: message.to,
        subject: message.subject,
        // Dev convenience only: the link contains a secret token and
        // must never reach production logs.
        ...(production ? {} : { link: message.link ?? null }),
      }),
    );
  }

  async sendPasswordReset(email: string, rawToken: string): Promise<MailResult> {
    const link = this.buildLink('resetToken', rawToken);
    return this.sendMail({
      to: email,
      subject: 'NEXORA — Réinitialisation du mot de passe / Password reset',
      link,
      text: [
        'Bonjour,',
        '',
        'Vous avez demandé la réinitialisation de votre mot de passe NEXORA.',
        'Ouvrez ce lien (valable 1 heure, utilisable une seule fois) :',
        link,
        '',
        "Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail :",
        'votre mot de passe reste inchangé.',
        '',
        '---',
        '',
        'Hello,',
        '',
        'You requested a password reset for your NEXORA account.',
        'Open this link (valid for 1 hour, single use):',
        link,
        '',
        'If you did not request this, ignore this email:',
        'your password stays unchanged.',
      ].join('\n'),
    });
  }

  async sendEmailVerification(
    email: string,
    rawToken: string,
  ): Promise<MailResult> {
    const link = this.buildLink('verifyToken', rawToken);
    return this.sendMail({
      to: email,
      subject: 'NEXORA — Vérifiez votre adresse e-mail / Verify your email',
      link,
      text: [
        'Bienvenue sur NEXORA,',
        '',
        'Confirmez votre adresse e-mail en ouvrant ce lien',
        '(valable 24 heures, utilisable une seule fois) :',
        link,
        '',
        "Si vous n'avez pas créé de compte NEXORA, ignorez cet e-mail.",
        '',
        '---',
        '',
        'Welcome to NEXORA,',
        '',
        'Confirm your email address by opening this link',
        '(valid for 24 hours, single use):',
        link,
        '',
        'If you did not create a NEXORA account, ignore this email.',
      ].join('\n'),
    });
  }
}
