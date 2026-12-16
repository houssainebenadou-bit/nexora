import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './modules/app.module';
import { getJwtSecret } from './modules/auth/auth.crypto';
import { corsOrigins } from './modules/common/cors';
import { installObservability } from './modules/common/observability';

export { corsOrigins };

async function bootstrap() {
  // Fail fast: never serve auth with a missing/weak signing secret.
  getJwtSecret();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });
  app.setGlobalPrefix('api');
  // Structured JSON request logs + request ids + GET /api/metrics
  // (METRICS_TOKEN-guarded) + global exception logging. The Vercel
  // serverless entry (api/index.ts) must call this too.
  installObservability(app);
  // Explicit origin allow-list + credentials for the refresh cookie.
  app.enableCors({ origin: corsOrigins(), credentials: true });
  // Product import sends up to 500 rows; backup import up to 20k rows.
  app.useBodyParser('json', { limit: '10mb' });
  app.useBodyParser('urlencoded', { limit: '2mb', extended: true });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.listen(process.env.PORT || 4000, '0.0.0.0');
}

// Only start the server when run directly, so tests can import helpers.
if (require.main === module) {
  bootstrap();
}
