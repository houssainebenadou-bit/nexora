import 'reflect-metadata';
import { ServiceUnavailableException } from '@nestjs/common';

jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { HealthController } from './health.controller';

describe('HealthController', () => {
  it('reports ok when the database answers SELECT 1', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]) };
    const controller = new HealthController(prisma as never);
    const result = await controller.check();
    expect(result.status).toBe('ok');
    expect(result.database).toBe('ok');
    // Additive detailed fields; original fields above stay compatible.
    expect(typeof result.version).toBe('string');
    expect(result.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(result.databaseMs).toBeGreaterThanOrEqual(0);
    expect(result.timestamp).toBeDefined();
    expect(prisma.$queryRaw).toHaveBeenCalled();
  });

  it('returns 503 degraded when the database is unreachable', async () => {
    const prisma = { $queryRaw: jest.fn().mockRejectedValue(new Error('down')) };
    const controller = new HealthController(prisma as never);
    await expect(controller.check()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    try {
      await controller.check();
      throw new Error('should have thrown');
    } catch (error) {
      const response = (error as ServiceUnavailableException).getResponse() as {
        status: string;
        database: string;
      };
      expect(response.status).toBe('degraded');
      expect(response.database).toBe('unreachable');
    }
  });
});
