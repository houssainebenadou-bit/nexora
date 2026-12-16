import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { AppModule } from '../src/modules/app.module';
import { getJwtSecret } from '../src/modules/auth/auth.crypto';
import { corsOrigins } from '../src/modules/common/cors';
import { installObservability } from '../src/modules/common/observability';

/**
 * Vercel serverless entry point for the NEXORA API.
 *
 * The Nest application is created once per warm function instance and
 * reused across invocations (the promise is cached at module scope).
 * A failed bootstrap clears the cache so the next invocation retries
 * instead of serving the same rejection forever.
 *
 * NOTE (duplication): the bootstrap configuration below intentionally
 * mirrors `src/main.ts` (global prefix, CORS, body-parser limits,
 * validation pipe) because `main.ts` does not export a shared
 * `createApp()` and is owned by another workstream. If the bootstrap
 * config in `main.ts` ever changes, change it here too — or better,
 * extract a shared `createApp()` used by both entry points.
 */

type ExpressHandler = (req: Request, res: Response) => void;

let cachedServer: Promise<ExpressHandler> | null = null;

async function createServer(): Promise<ExpressHandler> {
  // Fail fast: never serve auth with a missing/weak signing secret.
  getJwtSecret();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.setGlobalPrefix('api');
  installObservability(app);
  // Explicit origin allow-list (CORS_ORIGIN, comma-separated) +
  // credentials, so the browser may send/receive the refresh cookie
  // cross-site. Never reflect arbitrary origins here.
  app.enableCors({ origin: corsOrigins(), credentials: true });
  // Product import sends up to 500 rows; backup import up to 20k rows.
  // (Vercel still caps the request payload at ~4.5 MB on the platform
  // side, whatever limit is set here.)
  app.useBodyParser('json', { limit: '10mb' });
  app.useBodyParser('urlencoded', { limit: '2mb', extended: true });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  // Serverless: initialise the app, do not listen on a port.
  await app.init();
  return app.getHttpAdapter().getInstance() as ExpressHandler;
}

/**
 * Cross-site refresh cookie: on Vercel the web app and API are
 * different sites (*.vercel.app is a public suffix). The controller's
 * cookieAttributes() emits SameSite=None; Secure when
 * COOKIE_SECURE=true (SameSite=Lax locally), and refresh/logout check
 * Origin against the CORS allow-list as CSRF defence. All other
 * endpoints require a Bearer token, so no custom header is needed.
 */

export default async function handler(
  req: Request,
  res: Response,
): Promise<void> {
  if (!cachedServer) {
    cachedServer = createServer().catch((error: unknown) => {
      cachedServer = null;
      throw error;
    });
  }
  const server = await cachedServer;
  server(req, res);
}
