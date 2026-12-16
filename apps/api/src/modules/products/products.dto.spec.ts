import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreateProductDto,
  ImportProductsDto,
  SearchProductsDto,
  StockMovementDto,
  UpdateProductDto,
  validateImportRow,
} from './products.dto';
import { RegisterDto } from '../auth/auth.dto';
import { CreateOrderDto } from '../orders/orders.dto';

async function errorsFor<T extends object>(
  cls: new () => T,
  payload: Record<string, unknown>,
): Promise<string[]> {
  const instance = plainToInstance(cls, payload);
  const errors = await validate(instance);
  const collect = (list: typeof errors): string[] =>
    list.flatMap((e) => [
      ...Object.values(e.constraints ?? {}),
      ...collect(e.children ?? []),
    ]);
  return collect(errors);
}

describe('CreateProductDto', () => {
  it('accepts a valid product and trims strings', async () => {
    const dto = plainToInstance(CreateProductDto, {
      name: '  Laptop Pro  ',
      sku: ' LAP-001 ',
      unitPrice: 12000.5,
      initialStock: 10,
    });
    expect(dto.name).toBe('Laptop Pro');
    expect(dto.sku).toBe('LAP-001');
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('rejects an over-long name, a bad sku and a negative price', async () => {
    const messages = await errorsFor(CreateProductDto, {
      name: 'x'.repeat(121),
      sku: 'bad sku!',
      unitPrice: -1,
    });
    expect(messages.join(' ')).toMatch(/name must be shorter/);
    expect(messages.join(' ')).toMatch(/sku may only contain/);
    expect(messages.join(' ')).toMatch(/unitPrice must not be less than 0/);
  });

  it('rejects absurd stock and price values', async () => {
    const messages = await errorsFor(CreateProductDto, {
      name: 'Laptop',
      sku: 'LAP-1',
      unitPrice: 10_000_000_000,
      initialStock: 1_000_001,
    });
    expect(messages.join(' ')).toMatch(/unitPrice must not be greater/);
    expect(messages.join(' ')).toMatch(/initialStock must not be greater/);
  });
});

describe('StockMovementDto', () => {
  it('accepts a valid movement', async () => {
    await expect(
      errorsFor(StockMovementDto, { quantity: -3, reason: ' sale ' }),
    ).resolves.toHaveLength(0);
  });

  it('rejects non-integer and out-of-range quantities and long reasons', async () => {
    const messages = await errorsFor(StockMovementDto, {
      quantity: 1.5,
      reason: 'x'.repeat(256),
    });
    expect(messages.join(' ')).toMatch(/quantity must be an integer/);
    expect(messages.join(' ')).toMatch(/reason must be shorter/);

    const range = await errorsFor(StockMovementDto, {
      quantity: -1_000_001,
      reason: 'sale',
    });
    expect(range.join(' ')).toMatch(/quantity must not be less/);
  });
});

describe('SearchProductsDto', () => {
  it('accepts an absent or short query and rejects an over-long one', async () => {
    await expect(errorsFor(SearchProductsDto, {})).resolves.toHaveLength(0);
    await expect(
      errorsFor(SearchProductsDto, { q: 'lap' }),
    ).resolves.toHaveLength(0);
    const messages = await errorsFor(SearchProductsDto, {
      q: 'x'.repeat(101),
    });
    expect(messages.join(' ')).toMatch(/q must be shorter/);
  });
});

describe('UpdateProductDto', () => {
  it('accepts partial updates and categoryId null (clear)', async () => {
    await expect(
      errorsFor(UpdateProductDto, { reorderLevel: 2, categoryId: null }),
    ).resolves.toHaveLength(0);
    await expect(errorsFor(UpdateProductDto, {})).resolves.toHaveLength(0);
  });

  it('rejects negative reorderLevel and bad sku', async () => {
    const messages = await errorsFor(UpdateProductDto, {
      reorderLevel: -1,
      sku: 'bad sku!',
    });
    expect(messages.join(' ')).toMatch(/reorderLevel must not be less than 0/);
    expect(messages.join(' ')).toMatch(/sku may only contain/);
  });
});

describe('ImportProductsDto / validateImportRow', () => {
  it('caps imports at 500 rows and requires at least one', async () => {
    await expect(errorsFor(ImportProductsDto, { rows: [] })).resolves.not.toHaveLength(0);
    await expect(
      errorsFor(ImportProductsDto, { rows: Array.from({ length: 501 }, () => ({})) }),
    ).resolves.not.toHaveLength(0);
    await expect(
      errorsFor(ImportProductsDto, { rows: [{ name: 'x' }] }),
    ).resolves.toHaveLength(0);
  });

  it('accepts 2-decimal prices like 19.99 and trims fields', () => {
    const result = validateImportRow({
      name: '  Souris ',
      sku: ' MOU-1 ',
      unitPrice: 19.99,
    });
    expect(result).toEqual({
      row: { name: 'Souris', sku: 'MOU-1', unitPrice: 19.99, initialStock: undefined, reorderLevel: undefined, categoryName: undefined, trackLots: false },
    });
  });

  it('rejects non-numeric prices, fractional stock and unknown fields', () => {
    expect(validateImportRow({ name: 'Ab', sku: 'AB-1', unitPrice: '10' })).toMatchObject({
      error: expect.stringMatching(/unitPrice/),
    });
    expect(
      validateImportRow({ name: 'Ab', sku: 'AB-1', unitPrice: 10, initialStock: 1.5 }),
    ).toMatchObject({ error: expect.stringMatching(/initialStock/) });
    expect(
      validateImportRow({ name: 'Ab', sku: 'AB-1', unitPrice: 10, extra: 1 }),
    ).toMatchObject({ error: expect.stringMatching(/Unknown field/) });
    expect(validateImportRow('nope')).toMatchObject({
      error: expect.stringMatching(/object/),
    });
  });
});

describe('RegisterDto', () => {
  it('lowercases email and enforces password/fullName minimums', async () => {
    const dto = plainToInstance(RegisterDto, {
      fullName: ' Sara Benali ',
      email: ' Sara@Example.COM ',
      password: 'password123',
      organizationName: ' Alpha ',
    });
    expect(dto.email).toBe('sara@example.com');
    await expect(validate(dto)).resolves.toHaveLength(0);

    const messages = await errorsFor(RegisterDto, {
      fullName: 'S',
      email: 'not-an-email',
      password: 'short',
      organizationName: 'A',
    });
    expect(messages.length).toBeGreaterThanOrEqual(4);
  });
});

describe('CreateOrderDto', () => {
  it('accepts a valid order and rejects zero-quantity lines', async () => {
    await expect(
      errorsFor(CreateOrderDto, {
        customerId: 'c1',
        items: [{ productId: 'p1', quantity: 2 }],
        idempotencyKey: 'key-123',
      }),
    ).resolves.toHaveLength(0);
    const messages = await errorsFor(CreateOrderDto, {
      customerId: 'c1',
      items: [{ productId: 'p1', quantity: 0 }],
      idempotencyKey: 'key-123',
    });
    expect(messages.join(' ')).toMatch(/quantity must not be less than 1/);
    await expect(
      errorsFor(CreateOrderDto, { customerId: 'c1', items: [], idempotencyKey: 'k' }),
    ).resolves.not.toHaveLength(0);
  });
});
