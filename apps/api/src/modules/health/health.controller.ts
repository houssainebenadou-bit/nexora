import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Public } from '../common/common';
import { apiVersion } from '../common/observability';

const STARTED_AT = Date.now();

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Liveness + database ping. The original fields (status, service,
   * database, timestamp) are unchanged for existing consumers
   * (Vercel smoke checks, uptime monitors); version/uptime/db latency
   * are additive. No tenant data, no secrets — safe to keep public.
   */
  @Public()
  @Get()
  async check() {
    const timestamp = new Date().toISOString();
    const started = process.hrtime.bigint();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({
        status: 'degraded',
        service: 'nexora-api',
        database: 'unreachable',
        timestamp,
        version: apiVersion(),
        uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
      });
    }
    const databaseMs =
      Math.round((Number(process.hrtime.bigint() - started) / 1_000_000) * 100) /
      100;
    return {
      status: 'ok',
      service: 'nexora-api',
      database: 'ok',
      timestamp,
      version: apiVersion(),
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
      databaseMs,
    };
  }
}
