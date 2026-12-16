import 'reflect-metadata';
import { Test } from '@nestjs/testing';

jest.mock('../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { AppModule } from './app.module';
import { IS_PUBLIC_KEY, PERMISSIONS_KEY } from './common/common';
import { PrismaService } from '../prisma/prisma.service';

process.env.JWT_SECRET =
  process.env.JWT_SECRET ?? 'test-secret-test-secret-test-secret';

describe('AppModule wiring', () => {
  it('compiles the full DI graph with a mocked PrismaService', async () => {
    const prismaMock = new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === '$transaction') {
            return async (fn: (tx: unknown) => unknown) => fn(prismaMock);
          }
          return new Proxy({}, { get: () => async () => null });
        },
      },
    );
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prismaMock)
      .compile();
    expect(moduleRef).toBeDefined();
    await moduleRef.close();
  });

  it('every route declares a permission or is explicitly public (fail-closed)', () => {
    const controllers = Reflect.getMetadata(
      'controllers',
      AppModule,
    ) as (new (...args: never[]) => object)[];
    expect(controllers.length).toBeGreaterThanOrEqual(20);

    const unguarded: string[] = [];
    let routeCount = 0;
    for (const controller of controllers) {
      const basePath = Reflect.getMetadata('path', controller) as string;
      for (const method of Object.getOwnPropertyNames(controller.prototype)) {
        if (method === 'constructor') continue;
        const handler = (controller.prototype as Record<string, unknown>)[
          method
        ] as object;
        const routePath = Reflect.getMetadata('path', handler);
        if (routePath === undefined) continue;
        routeCount++;
        const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, handler);
        const permissions = Reflect.getMetadata(PERMISSIONS_KEY, handler);
        if (!isPublic && (!permissions || permissions.length === 0)) {
          unguarded.push(`${controller.name}.${method} (${basePath}/${routePath})`);
        }
      }
    }
    expect(routeCount).toBeGreaterThanOrEqual(70);
    expect(unguarded).toEqual([]);
  });
});
