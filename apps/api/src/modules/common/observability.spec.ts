import 'reflect-metadata';
import { HttpException, HttpStatus } from '@nestjs/common';
import {
  MetricsRegistry,
  ObservabilityExceptionFilter,
  apiVersion,
  metricsAuth,
  observabilityMiddleware,
  resolveRequestId,
  safePath,
} from './observability';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const apiPackage = require('../../../package.json') as { version: string };

function fakeRes() {
  const listeners: Record<string, () => void> = {};
  return {
    statusCode: 200,
    headers: {} as Record<string, string>,
    headStatus: 0,
    body: '',
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    on(event: string, listener: () => void) {
      listeners[event] = listener;
    },
    writeHead(status: number) {
      this.headStatus = status;
      this.statusCode = status;
    },
    end(body?: string) {
      this.body = body ?? '';
    },
    finish() {
      listeners.finish?.();
    },
  };
}

describe('observability helpers', () => {
  it('keeps a sane inbound request id and mints one otherwise', () => {
    expect(resolveRequestId('abc-123_X.y')).toBe('abc-123_X.y');
    expect(resolveRequestId('bad id with spaces')).not.toBe('bad id with spaces');
    expect(resolveRequestId(undefined)).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId('x'.repeat(200))).not.toBe('x'.repeat(200));
  });

  it('reports the package version when no version env is set (serverless)', () => {
    const savedApp = process.env.APP_VERSION;
    const savedNpm = process.env.npm_package_version;
    delete process.env.APP_VERSION;
    delete process.env.npm_package_version;
    try {
      // Regression: the live /api/health used to report "unknown"
      // because the serverless runtime sets neither env variable.
      expect(apiVersion()).toBe(apiPackage.version);
      expect(apiVersion()).not.toBe('unknown');
    } finally {
      if (savedApp !== undefined) process.env.APP_VERSION = savedApp;
      if (savedNpm !== undefined) process.env.npm_package_version = savedNpm;
    }
  });

  it('strips query strings from logged paths', () => {
    expect(safePath('/api/products?search=secret')).toBe('/api/products');
    expect(safePath(undefined)).toBe('/');
  });
});

describe('MetricsRegistry', () => {
  it('counts by status class and latency bucket', () => {
    const registry = new MetricsRegistry();
    registry.record(200, 5);
    registry.record(404, 120);
    registry.record(500, 9000);
    const snap = registry.snapshot();
    expect(snap.requests.total).toBe(3);
    expect(snap.requests.byStatusClass).toMatchObject({
      '2xx': 1,
      '4xx': 1,
      '5xx': 1,
    });
    expect(snap.requests.errors5xx).toBe(1);
    expect(snap.latencyMs.histogram['<=10ms']).toBe(1);
    expect(snap.latencyMs.histogram['<=250ms']).toBe(1);
    expect(snap.latencyMs.histogram['>5000ms']).toBe(1);
    expect(snap.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });
});

describe('metricsAuth', () => {
  it('is disabled (404) when METRICS_TOKEN is unset', () => {
    expect(metricsAuth('Bearer anything', undefined)).toBe('disabled');
    expect(metricsAuth('Bearer anything', '')).toBe('disabled');
  });

  it('requires an exact Bearer token', () => {
    expect(metricsAuth('Bearer s3cret-token', 's3cret-token')).toBe('ok');
    expect(metricsAuth('Bearer wrong-token!', 's3cret-token')).toBe('unauthorized');
    expect(metricsAuth('s3cret-token', 's3cret-token')).toBe('unauthorized');
    expect(metricsAuth(undefined, 's3cret-token')).toBe('unauthorized');
  });
});

describe('observabilityMiddleware', () => {
  it('logs one JSON line without query/PII and echoes request id', () => {
    const lines: string[] = [];
    const registry = new MetricsRegistry();
    const mw = observabilityMiddleware({
      writer: (l) => lines.push(l),
      registry,
    });
    const req = {
      method: 'post',
      originalUrl: '/api/orders?token=should-not-log',
      headers: { 'x-request-id': 'req-42', authorization: 'Bearer secret' },
    };
    const res = fakeRes();
    res.statusCode = 201;
    const next = jest.fn();
    mw(req as never, res as never, next);
    expect(next).toHaveBeenCalled();
    expect(res.headers['x-request-id']).toBe('req-42');
    res.finish();
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]);
    expect(parsed).toMatchObject({
      level: 'info',
      msg: 'request',
      requestId: 'req-42',
      method: 'POST',
      path: '/api/orders',
      status: 201,
    });
    expect(lines[0]).not.toContain('should-not-log');
    expect(lines[0]).not.toContain('secret');
    expect(registry.snapshot().requests.total).toBe(1);
  });

  it('does not log health checks but still counts them', () => {
    const lines: string[] = [];
    const registry = new MetricsRegistry();
    const mw = observabilityMiddleware({
      writer: (l) => lines.push(l),
      registry,
    });
    const res = fakeRes();
    mw(
      { method: 'GET', originalUrl: '/api/health', headers: {} } as never,
      res as never,
      jest.fn(),
    );
    res.finish();
    expect(lines).toHaveLength(0);
    expect(registry.snapshot().requests.byStatusClass['2xx']).toBe(1);
  });

  it('serves /api/metrics only with the token; 404 when unset', () => {
    const registry = new MetricsRegistry();
    const mw = observabilityMiddleware({ writer: () => undefined, registry });
    const previous = process.env.METRICS_TOKEN;
    try {
      delete process.env.METRICS_TOKEN;
      const res404 = fakeRes();
      const next = jest.fn();
      mw(
        { method: 'GET', originalUrl: '/api/metrics', headers: {} } as never,
        res404 as never,
        next,
      );
      expect(res404.headStatus).toBe(404);
      expect(next).not.toHaveBeenCalled();

      process.env.METRICS_TOKEN = 'metrics-token-123';
      const res401 = fakeRes();
      mw(
        { method: 'GET', originalUrl: '/api/metrics', headers: {} } as never,
        res401 as never,
        jest.fn(),
      );
      expect(res401.headStatus).toBe(401);

      const res200 = fakeRes();
      mw(
        {
          method: 'GET',
          originalUrl: '/api/metrics',
          headers: { authorization: 'Bearer metrics-token-123' },
        } as never,
        res200 as never,
        jest.fn(),
      );
      expect(res200.headStatus).toBe(200);
      const body = JSON.parse(res200.body);
      expect(body.service).toBe('nexora-api');
      expect(body.requests.total).toBeGreaterThanOrEqual(3);
      expect(body.latencyMs.histogram).toBeDefined();
    } finally {
      if (previous === undefined) delete process.env.METRICS_TOKEN;
      else process.env.METRICS_TOKEN = previous;
    }
  });
});

describe('ObservabilityExceptionFilter', () => {
  function host(req: unknown, res: unknown) {
    return {
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => res,
      }),
    } as never;
  }

  it('preserves HttpException shape and logs without the message', () => {
    const lines: string[] = [];
    const filter = new ObservabilityExceptionFilter((l) => lines.push(l));
    const json = jest.fn();
    const res = { status: jest.fn().mockReturnValue({ json }) };
    filter.catch(
      new HttpException(
        { statusCode: 400, message: 'email user@example.com invalid' },
        HttpStatus.BAD_REQUEST,
      ),
      host(
        { method: 'POST', originalUrl: '/api/auth/login', headers: {}, requestId: 'r1' },
        res,
      ),
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      statusCode: 400,
      message: 'email user@example.com invalid',
    });
    const parsed = JSON.parse(lines[0]);
    expect(parsed).toMatchObject({ msg: 'exception', status: 400, requestId: 'r1' });
    expect(lines[0]).not.toContain('user@example.com');
  });

  it('turns unknown errors into a generic 500', () => {
    const lines: string[] = [];
    const filter = new ObservabilityExceptionFilter((l) => lines.push(l));
    const json = jest.fn();
    const res = { status: jest.fn().mockReturnValue({ json }) };
    filter.catch(
      new Error('db password leaked in message'),
      host({ method: 'GET', originalUrl: '/api/products', headers: {} }, res),
    );
    expect(res.status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      statusCode: 500,
      message: 'Internal server error',
    });
    expect(lines[0]).not.toContain('password');
    expect(JSON.parse(lines[0]).errorName).toBe('Error');
  });
});
