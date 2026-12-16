import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { randomUUID, timingSafeEqual } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Observability (v0.6.0 item 3): structured JSON request logs, request
 * ids, in-memory metrics and a token-guarded GET /api/metrics.
 *
 * Privacy rules: logs contain ONLY method, path (query string stripped),
 * status, duration and request id. Never bodies, headers, cookies,
 * tokens, query strings or any other PII/secret material.
 *
 * Wiring: `installObservability(app)` from BOTH entry points
 * (src/main.ts and the Vercel serverless entry api/index.ts). The
 * middleware intercepts GET /api/metrics itself, so no controller /
 * app.module registration is needed.
 *
 * Metrics are per-process in-memory counters: on serverless each warm
 * instance counts separately and resets on cold start. They are an
 * operational smoke signal, not a billing/audit source of truth.
 */

export const REQUEST_ID_HEADER = 'x-request-id';
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/** Accept a sane inbound request id, otherwise mint one. */
export function resolveRequestId(inbound: unknown): string {
  if (typeof inbound === 'string' && REQUEST_ID_PATTERN.test(inbound)) {
    return inbound;
  }
  return randomUUID();
}

/** Path without query string (queries can carry tokens/PII). */
export function safePath(url: string | undefined): string {
  if (!url) return '/';
  const path = url.split('?')[0].split('#')[0];
  return path.startsWith('/') ? path : `/${path}`;
}

export type LogWriter = (line: string) => void;

const defaultWriter: LogWriter = (line) => process.stdout.write(`${line}\n`);

export function logJson(
  fields: Record<string, unknown>,
  writer: LogWriter = defaultWriter,
): void {
  writer(JSON.stringify({ ts: new Date().toISOString(), ...fields }));
}

/* ---------------------------------------------------------------- metrics */

export const LATENCY_BUCKETS_MS = [
  10, 50, 100, 250, 500, 1000, 2500, 5000,
] as const;

export class MetricsRegistry {
  private readonly startedAt = Date.now();
  private total = 0;
  private readonly byStatusClass: Record<string, number> = {
    '1xx': 0,
    '2xx': 0,
    '3xx': 0,
    '4xx': 0,
    '5xx': 0,
    other: 0,
  };
  private readonly buckets: number[] = LATENCY_BUCKETS_MS.map(() => 0);
  private overflow = 0;
  private latencySumMs = 0;
  private errors = 0;

  record(status: number, durationMs: number): void {
    this.total += 1;
    const cls =
      status >= 100 && status < 600 ? `${Math.floor(status / 100)}xx` : 'other';
    this.byStatusClass[cls] += 1;
    if (status >= 500) this.errors += 1;
    const ms = Math.max(0, durationMs);
    this.latencySumMs += ms;
    const idx = LATENCY_BUCKETS_MS.findIndex((bound) => ms <= bound);
    if (idx === -1) this.overflow += 1;
    else this.buckets[idx] += 1;
  }

  snapshot(now: number = Date.now()) {
    const histogram: Record<string, number> = {};
    LATENCY_BUCKETS_MS.forEach((bound, i) => {
      histogram[`<=${bound}ms`] = this.buckets[i];
    });
    histogram['>5000ms'] = this.overflow;
    return {
      service: 'nexora-api',
      version: apiVersion(),
      uptimeSeconds: Math.floor((now - this.startedAt) / 1000),
      requests: {
        total: this.total,
        byStatusClass: { ...this.byStatusClass },
        errors5xx: this.errors,
      },
      latencyMs: {
        count: this.total,
        sum: Math.round(this.latencySumMs),
        mean:
          this.total === 0
            ? 0
            : Math.round((this.latencySumMs / this.total) * 100) / 100,
        histogram,
      },
    };
  }
}

export const metrics = new MetricsRegistry();

let cachedPackageVersion: string | null = null;

/**
 * Version reported by /api/health and /api/metrics.
 *
 * APP_VERSION / npm_package_version win when set, but neither exists
 * in the Vercel serverless runtime (the function is not started via
 * npm), which used to make the live health endpoint report
 * "unknown". Fall back to this package's own package.json, resolved
 * relative to this file so it works from src/modules/common (ts-jest /
 * ts-node), dist/modules/common (nest build) and the traced serverless
 * bundle (src/modules/common under the project root). The package name is
 * checked so a stray parent package.json is never misreported.
 * The file read is cached after the first successful lookup.
 */
export function apiVersion(): string {
  const fromEnv = process.env.APP_VERSION || process.env.npm_package_version;
  if (fromEnv) return fromEnv;
  if (cachedPackageVersion) return cachedPackageVersion;
  const candidates = [
    join(__dirname, '..', '..', '..', 'package.json'),
    join(__dirname, '..', '..', '..', '..', 'package.json'),
    join(process.cwd(), 'package.json'),
  ];
  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as {
        name?: unknown;
        version?: unknown;
      };
      if (pkg.name === '@nexora/api' && typeof pkg.version === 'string') {
        cachedPackageVersion = pkg.version;
        return cachedPackageVersion;
      }
    } catch {
      // Missing/unreadable candidate: try the next location.
    }
  }
  return 'unknown';
}

/* ------------------------------------------------------------ metrics auth */

/**
 * GET /api/metrics auth decision:
 * - METRICS_TOKEN unset/empty -> 'disabled' (endpoint answers 404, so
 *   its existence is not advertised on deployments that do not use it)
 * - Bearer token mismatch     -> 'unauthorized' (401)
 * - exact match (constant-time) -> 'ok'
 */
export function metricsAuth(
  authorization: unknown,
  token: string | undefined = process.env.METRICS_TOKEN,
): 'ok' | 'unauthorized' | 'disabled' {
  if (!token) return 'disabled';
  if (typeof authorization !== 'string') return 'unauthorized';
  const match = /^Bearer (.+)$/.exec(authorization);
  if (!match) return 'unauthorized';
  const given = Buffer.from(match[1]);
  const expected = Buffer.from(token);
  if (given.length !== expected.length) return 'unauthorized';
  return timingSafeEqual(given, expected) ? 'ok' : 'unauthorized';
}

/* --------------------------------------------------------------- middleware */

interface MinimalRequest {
  method?: string;
  url?: string;
  originalUrl?: string;
  headers: Record<string, string | string[] | undefined>;
  requestId?: string;
}

interface MinimalResponse {
  statusCode: number;
  setHeader(name: string, value: string): void;
  on(event: 'finish', listener: () => void): void;
  writeHead?(status: number, headers: Record<string, string>): void;
  end?(body?: string): void;
}

export interface ObservabilityOptions {
  writer?: LogWriter;
  registry?: MetricsRegistry;
  /** Paths counted in metrics but not logged (health-check spam). */
  silentPaths?: string[];
}

export function observabilityMiddleware(options: ObservabilityOptions = {}) {
  const writer = options.writer ?? defaultWriter;
  const registry = options.registry ?? metrics;
  const silent = new Set(options.silentPaths ?? ['/api/health', '/api/metrics']);

  return (
    req: MinimalRequest,
    res: MinimalResponse,
    next: () => void,
  ): void => {
    const started = process.hrtime.bigint();
    const requestId = resolveRequestId(req.headers[REQUEST_ID_HEADER]);
    req.requestId = requestId;
    res.setHeader(REQUEST_ID_HEADER, requestId);
    const path = safePath(req.originalUrl ?? req.url);
    const method = (req.method ?? 'GET').toUpperCase();

    // Token-guarded metrics, served here so no controller registration
    // is required. Counted like any request, never logged.
    if (method === 'GET' && path === '/api/metrics') {
      const decision = metricsAuth(req.headers.authorization);
      const status =
        decision === 'ok' ? 200 : decision === 'disabled' ? 404 : 401;
      registry.record(status, 0);
      const body =
        decision === 'ok'
          ? JSON.stringify(registry.snapshot())
          : JSON.stringify({
              statusCode: status,
              message: status === 404 ? 'Not found' : 'Unauthorized',
            });
      res.writeHead?.(status, {
        'content-type': 'application/json',
        [REQUEST_ID_HEADER]: requestId,
        'cache-control': 'no-store',
      });
      res.end?.(body);
      return;
    }

    res.on('finish', () => {
      const durationMs =
        Number(process.hrtime.bigint() - started) / 1_000_000;
      registry.record(res.statusCode, durationMs);
      if (silent.has(path)) return;
      logJson(
        {
          level:
            res.statusCode >= 500
              ? 'error'
              : res.statusCode >= 400
                ? 'warn'
                : 'info',
          msg: 'request',
          requestId,
          method,
          path,
          status: res.statusCode,
          durationMs: Math.round(durationMs * 100) / 100,
        },
        writer,
      );
    });
    next();
  };
}

/* --------------------------------------------------------- global errors */

/**
 * Global exception filter: logs every unhandled/HTTP error as one JSON
 * line (status, path, request id, error class name only — never the
 * message, which can embed user data from Prisma/validation) and
 * preserves Nest's normal response shape.
 */
@Catch()
export class ObservabilityExceptionFilter implements ExceptionFilter {
  constructor(private readonly writer: LogWriter = defaultWriter) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<MinimalRequest>();
    const res = ctx.getResponse<{
      status(code: number): { json(body: unknown): void };
    }>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: unknown = {
      statusCode: status,
      message: 'Internal server error',
    };
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();
      body =
        typeof response === 'string'
          ? { statusCode: status, message: response }
          : response;
    }

    logJson(
      {
        level: status >= 500 ? 'error' : 'warn',
        msg: 'exception',
        requestId: req.requestId ?? resolveRequestId(req.headers?.[REQUEST_ID_HEADER]),
        method: (req.method ?? 'GET').toUpperCase(),
        path: safePath(req.originalUrl ?? req.url),
        status,
        errorName:
          exception instanceof Error ? exception.constructor.name : 'UnknownError',
      },
      this.writer,
    );

    res.status(status).json(body);
  }
}

/* ----------------------------------------------------------------- wiring */

interface ObservableApp {
  use(...args: unknown[]): unknown;
  useGlobalFilters(...filters: unknown[]): unknown;
}

/**
 * One-call wiring for both entry points. Call BEFORE listen()/init(),
 * after setGlobalPrefix('api') (order vs CORS/body-parser is irrelevant
 * for logging; registering first also times body parsing).
 */
export function installObservability(
  app: ObservableApp,
  options: ObservabilityOptions = {},
): void {
  app.use(observabilityMiddleware(options));
  app.useGlobalFilters(new ObservabilityExceptionFilter(options.writer));
}
