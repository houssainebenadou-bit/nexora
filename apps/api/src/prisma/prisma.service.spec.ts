import 'reflect-metadata';

/**
 * withOrganization must issue exactly one transaction-local
 * set_config('app.current_org_id', <orgId>, true) — with the org id as
 * a BOUND parameter — before running the callback with the tx client.
 * PrismaClient is mocked so no database/engine is needed.
 */
jest.mock('@prisma/client', () => ({
  PrismaClient: class PrismaClient {},
  Prisma: {},
}));

import { PrismaService } from './prisma.service';

function makeService() {
  const service = Object.create(PrismaService.prototype) as PrismaService;
  const calls: { strings: string[]; values: unknown[] }[] = [];
  const tx = {
    $executeRaw: jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ strings: [...strings], values });
      return Promise.resolve(1);
    }),
  };
  const $transaction = jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
    fn(tx),
  );
  Object.assign(service, { $transaction });
  return { service, tx, $transaction, calls };
}

describe('PrismaService.withOrganization', () => {
  it('sets app.current_org_id (tx-local, bound param) then runs fn(tx)', async () => {
    const { service, tx, $transaction, calls } = makeService();
    const order: string[] = [];
    tx.$executeRaw.mockImplementation(
      (strings: TemplateStringsArray, ...values: unknown[]) => {
        order.push('set_config');
        calls.push({ strings: [...strings], values });
        return Promise.resolve(1);
      },
    );

    const result = await service.withOrganization('org_123', async (client) => {
      order.push('fn');
      expect(client).toBe(tx);
      return 'done';
    });

    expect(result).toBe('done');
    expect($transaction).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['set_config', 'fn']);
    expect(calls).toHaveLength(1);
    expect(calls[0].strings.join('?')).toContain(
      "set_config('app.current_org_id', ?, true)",
    );
    // Org id travels as a bound parameter, never interpolated into SQL.
    expect(calls[0].values).toEqual(['org_123']);
    expect(calls[0].strings.join('')).not.toContain('org_123');
  });

  it('forwards isolationLevel/timeout options to the transaction', async () => {
    const { service, $transaction } = makeService();
    await service.withOrganization('org_1', async () => 'ok', {
      isolationLevel: 'Serializable' as never,
      timeout: 55_000,
    });
    expect($transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 10_000,
      timeout: 55_000,
      isolationLevel: 'Serializable',
    });
  });

  it('rejects an empty organization id without opening a transaction', async () => {
    const { service, $transaction } = makeService();
    await expect(
      service.withOrganization('  ', async () => 'never'),
    ).rejects.toThrow(/organizationId is required/);
    expect($transaction).not.toHaveBeenCalled();
  });

  it('propagates callback errors (transaction rolls back)', async () => {
    const { service } = makeService();
    await expect(
      service.withOrganization('org_1', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });
});
