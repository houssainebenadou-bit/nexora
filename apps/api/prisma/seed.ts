import { PrismaClient } from '@prisma/client';
// Same scrypt format as the API (auth.crypto has no Nest imports, so
// ts-node can load it directly from the seed).
import { hashPassword } from '../src/modules/auth/auth.crypto';

const prisma = new PrismaClient();

/**
 * Idempotent demo seed, only when SEED_DEMO=true (the docker compose
 * default for local demos). Safe to run on every container start:
 * existing rows are found by their unique keys and left untouched, and
 * seed orders are applied once (idempotency keys seed-order-*) so stock
 * is never decremented twice.
 *
 * Demo login (local demo only): demo@nexora.local / Demo1234!
 */
async function main() {
  if (process.env.SEED_DEMO !== 'true') {
    console.log('SEED_DEMO is not "true"; skipping demo seed.');
    return;
  }

  let org = await prisma.organization.upsert({
    where: { slug: 'demo-company' },
    update: {},
    create: { name: 'NEXORA Demo Company', slug: 'demo-company' },
  });
  // Fictional Moroccan legal profile for invoice demos (only filled
  // when empty, so a customized demo org is never overwritten).
  if (!org.ice) {
    org = await prisma.organization.update({
      where: { id: org.id },
      data: {
        legalName: 'NEXORA Demo Company SARL',
        ice: '001234567000089',
        taxId: '12345678',
        rc: 'RC Errachidia 12345',
        address: 'Zone industrielle, Errachidia',
        phone: '+212 5 35 00 00 00',
      },
    });
  }

  // Main + secondary warehouses. The main one is default unless the
  // organization already chose another default.
  const existingDefault = await prisma.warehouse.findFirst({
    where: { organizationId: org.id, isDefault: true, archivedAt: null },
  });
  const mainWarehouse = await prisma.warehouse.upsert({
    where: {
      organizationId_name: { organizationId: org.id, name: 'Main warehouse' },
    },
    update: { archivedAt: null },
    create: {
      organizationId: org.id,
      name: 'Main warehouse',
      code: 'WH-MAIN',
      isDefault: !existingDefault,
    },
  });
  const secondaryWarehouse = await prisma.warehouse.upsert({
    where: {
      organizationId_name: {
        organizationId: org.id,
        name: 'Secondary warehouse',
      },
    },
    update: { archivedAt: null },
    create: {
      organizationId: org.id,
      name: 'Secondary warehouse',
      code: 'WH-2',
      isDefault: false,
    },
  });
  const defaultWarehouse = existingDefault ?? mainWarehouse;

  const demoUser = await prisma.user.upsert({
    where: { email: 'demo@nexora.local' },
    update: {},
    create: {
      fullName: 'Demo Owner',
      email: 'demo@nexora.local',
      passwordHash: await hashPassword('Demo1234!'),
      lastOrganizationId: org.id,
      // Demo account is seeded verified so verification-gated actions
      // work out of the box in the local demo.
      emailVerifiedAt: new Date(),
    },
  });
  // Backfill once for demo users created by older seeds; an already
  // verified timestamp is never overwritten.
  const demoUserPatch: { lastOrganizationId?: string; emailVerifiedAt?: Date } = {};
  if (!demoUser.lastOrganizationId) demoUserPatch.lastOrganizationId = org.id;
  if (!demoUser.emailVerifiedAt) demoUserPatch.emailVerifiedAt = new Date();
  if (Object.keys(demoUserPatch).length > 0) {
    await prisma.user.update({
      where: { id: demoUser.id },
      data: demoUserPatch,
    });
  }
  await prisma.membership.upsert({
    where: {
      userId_organizationId: { userId: demoUser.id, organizationId: org.id },
    },
    update: { role: 'OWNER' },
    create: { userId: demoUser.id, organizationId: org.id, role: 'OWNER' },
  });

  const categoryByName = new Map<string, string>();
  for (const name of ['Électronique', 'Accessoires', 'Bureau']) {
    const category = await prisma.category.upsert({
      where: { organizationId_name: { organizationId: org.id, name } },
      update: {},
      create: { organizationId: org.id, name },
    });
    categoryByName.set(name, category.id);
  }

  const productSpecs = [
    { name: 'Laptop Pro 14', sku: 'LAP-014', unitPrice: 12500, costPrice: 9800, taxRate: 20, stock: 18, reorderLevel: 5, category: 'Électronique' },
    { name: 'Souris sans fil', sku: 'MOU-002', unitPrice: 180, costPrice: 110, taxRate: 20, stock: 7, reorderLevel: 10, category: 'Accessoires' },
    { name: "Station d'accueil USB-C", sku: 'DOC-010', unitPrice: 950, costPrice: 640, taxRate: 20, stock: 3, reorderLevel: 5, category: 'Accessoires' },
    { name: 'Clavier mécanique', sku: 'KEY-003', unitPrice: 450, costPrice: 280, taxRate: 20, stock: 12, reorderLevel: 4, category: 'Accessoires' },
    { name: 'Écran 27 pouces', sku: 'MON-027', unitPrice: 3200, costPrice: 2400, taxRate: 20, stock: 4, reorderLevel: 3, category: 'Électronique' },
    { name: 'Chaise de bureau', sku: 'CHR-001', unitPrice: 1800, costPrice: 1150, taxRate: 20, stock: 6, reorderLevel: 2, category: 'Bureau' },
    // Lot-tracked demo product (round 3): near-expiry + future lots
    // are seeded below, reconciling exactly with its stock levels.
    { name: 'Café en grains 1kg', sku: 'CAF-001', unitPrice: 145, costPrice: 92, taxRate: 10, stock: 24, reorderLevel: 6, category: 'Bureau', trackLots: true },
  ];

  const productBySku = new Map<string, { id: string; name: string; sku: string; unitPrice: unknown; costPrice: unknown; taxRate: number }>();
  for (const spec of productSpecs) {
    const categoryId = categoryByName.get(spec.category) ?? null;
    let product = await prisma.product.findUnique({
      where: { organizationId_sku: { organizationId: org.id, sku: spec.sku } },
    });
    if (!product) {
      product = await prisma.product.create({
        data: {
          organizationId: org.id,
          name: spec.name,
          sku: spec.sku,
          unitPrice: spec.unitPrice,
          costPrice: spec.costPrice,
          taxRate: spec.taxRate,
          stock: spec.stock,
          reorderLevel: spec.reorderLevel,
          trackLots: Boolean(
            (spec as { trackLots?: boolean }).trackLots,
          ),
          categoryId,
        },
      });
      const createdProduct = product;
      // Split opening stock across both warehouses (levels sum to
      // the cached product stock).
      const secondaryQty = Math.floor(spec.stock / 3);
      const mainQty = spec.stock - secondaryQty;
      await prisma.stockLevel.createMany({
        data: [
          {
            organizationId: org.id,
            productId: createdProduct.id,
            warehouseId: mainWarehouse.id,
            quantity: mainQty,
          },
          {
            organizationId: org.id,
            productId: createdProduct.id,
            warehouseId: secondaryWarehouse.id,
            quantity: secondaryQty,
          },
        ],
      });
      const openingMovements = [
        { warehouseId: mainWarehouse.id, quantity: mainQty },
        { warehouseId: secondaryWarehouse.id, quantity: secondaryQty },
      ].filter((m) => m.quantity > 0);
      if (openingMovements.length > 0) {
        await prisma.stockMovement.createMany({
          data: openingMovements.map((m) => ({
            organizationId: org.id,
            productId: createdProduct.id,
            warehouseId: m.warehouseId,
            quantity: m.quantity,
            reason: 'Initial stock',
          })),
        });
      }
    } else {
      if (!product) throw new Error('unreachable: product exists in else branch');
      // Backfill category/cost on rows from older seeds, and split
      // levels once when only the main warehouse holds everything.
      const patch: {
        categoryId?: string;
        reorderLevel?: number;
        costPrice?: number;
        taxRate?: number;
      } = {};
      if (!product.categoryId && categoryId) {
        patch.categoryId = categoryId;
        patch.reorderLevel = spec.reorderLevel;
      }
      if (Number(product.costPrice) === 0) {
        patch.costPrice = spec.costPrice;
        patch.taxRate = spec.taxRate;
      }
      if (Object.keys(patch).length > 0) {
        product = await prisma.product.update({
          where: { id: product.id },
          data: patch,
        });
      }
      const levels = await prisma.stockLevel.findMany({
        where: { organizationId: org.id, productId: product.id },
      });
      if (levels.length === 0) {
        const secondaryQty = Math.floor(product.stock / 3);
        await prisma.stockLevel.createMany({
          data: [
            {
              organizationId: org.id,
              productId: product.id,
              warehouseId: mainWarehouse.id,
              quantity: product.stock - secondaryQty,
            },
            {
              organizationId: org.id,
              productId: product.id,
              warehouseId: secondaryWarehouse.id,
              quantity: secondaryQty,
            },
          ],
        });
      } else if (
        levels.length === 1 &&
        levels[0].warehouseId === mainWarehouse.id &&
        levels[0].quantity === product.stock &&
        product.stock >= 3
      ) {
        const secondaryQty = Math.floor(product.stock / 3);
        await prisma.$transaction([
          prisma.stockLevel.update({
            where: { id: levels[0].id },
            data: { quantity: product.stock - secondaryQty },
          }),
          prisma.stockLevel.create({
            data: {
              organizationId: org.id,
              productId: product.id,
              warehouseId: secondaryWarehouse.id,
              quantity: secondaryQty,
            },
          }),
        ]);
      }
    }
    productBySku.set(spec.sku, product);
  }

  // Lots for the lot-tracked demo product, created once from the
  // CURRENT levels (so a demo database where stock already moved
  // still reconciles): part of the main warehouse expires in ~10
  // days (expiring-soon alert), the rest in ~180 days. Existing lots
  // are left untouched on re-runs.
  const lotProduct = productBySku.get('CAF-001');
  if (lotProduct) {
    await prisma.product.update({
      where: { id: lotProduct.id },
      data: { trackLots: true },
    });
    const existingLots = await prisma.lot.findMany({
      where: { organizationId: org.id, productId: lotProduct.id },
      select: { id: true },
    });
    if (existingLots.length === 0) {
      const dayMs = 24 * 60 * 60 * 1000;
      const utcDay = (offsetDays: number) => {
        const now = new Date();
        return new Date(
          Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) +
            offsetDays * dayMs,
        );
      };
      const levels = await prisma.stockLevel.findMany({
        where: { organizationId: org.id, productId: lotProduct.id },
      });
      const lotRows: {
        organizationId: string;
        productId: string;
        warehouseId: string;
        lotNumber: string;
        expiryDate: Date;
        quantity: number;
      }[] = [];
      for (const level of levels) {
        if (level.quantity <= 0) continue;
        if (level.warehouseId === mainWarehouse.id) {
          const nearExpiryQty = Math.min(6, level.quantity);
          lotRows.push({
            organizationId: org.id,
            productId: lotProduct.id,
            warehouseId: level.warehouseId,
            lotNumber: 'CAF-2026-A',
            expiryDate: utcDay(10),
            quantity: nearExpiryQty,
          });
          if (level.quantity > nearExpiryQty) {
            lotRows.push({
              organizationId: org.id,
              productId: lotProduct.id,
              warehouseId: level.warehouseId,
              lotNumber: 'CAF-2026-B',
              expiryDate: utcDay(180),
              quantity: level.quantity - nearExpiryQty,
            });
          }
        } else {
          lotRows.push({
            organizationId: org.id,
            productId: lotProduct.id,
            warehouseId: level.warehouseId,
            lotNumber: 'CAF-2026-B',
            expiryDate: utcDay(180),
            quantity: level.quantity,
          });
        }
      }
      if (lotRows.length > 0) {
        await prisma.lot.createMany({ data: lotRows });
      }
    }
  }

  const customerSpecs = [
    {
      name: 'Sara Benali',
      email: 'sara.benali@example.com',
      phone: '+212 6 61 00 00 01',
      // Fictional Customer 360 note (demo only).
      notes: 'Cliente fidèle (démo) : préfère la livraison le matin.',
    },
    { name: 'Youssef Amrani', email: 'youssef.amrani@example.com', phone: '+212 6 61 00 00 02' },
    { name: 'Atlas Négoce SARL', email: 'contact@atlas-negoce.example.com', phone: '+212 5 24 00 00 03' },
  ];
  const customers = [];
  for (const spec of customerSpecs) {
    const existing = await prisma.customer.findFirst({
      where: { organizationId: org.id, email: spec.email },
    });
    if (existing) {
      // Backfill the demo note once, only while notes are empty, so a
      // note edited in the demo is never overwritten on re-seed.
      const demoNotes = (spec as { notes?: string }).notes;
      customers.push(
        demoNotes && !existing.notes
          ? await prisma.customer.update({
              where: { id: existing.id },
              data: { notes: demoNotes },
            })
          : existing,
      );
    } else {
      customers.push(
        await prisma.customer.create({
          data: { organizationId: org.id, ...spec },
        }),
      );
    }
  }

  const orderSpecs = [
    {
      key: 'seed-order-1',
      customer: customers[0],
      items: [
        { sku: 'LAP-014', quantity: 1 },
        { sku: 'MOU-002', quantity: 2 },
      ],
    },
    {
      key: 'seed-order-2',
      customer: customers[2],
      items: [
        { sku: 'MON-027', quantity: 1 },
        { sku: 'KEY-003', quantity: 3 },
      ],
    },
    {
      key: 'seed-order-3',
      customer: customers[1],
      items: [
        { sku: 'DOC-010', quantity: 1 },
        { sku: 'CHR-001', quantity: 2 },
      ],
    },
  ];

  for (const spec of orderSpecs) {
    const existing = await prisma.salesOrder.findFirst({
      where: { organizationId: org.id, idempotencyKey: spec.key },
      select: { id: true },
    });
    if (existing) continue; // already applied: never decrement twice

    const lines = spec.items.map((item) => ({
      product: productBySku.get(item.sku)!,
      quantity: item.quantity,
    }));
    const totalCents = lines.reduce(
      (sum, line) =>
        sum + Math.round(Number(line.product.unitPrice) * 100) * line.quantity,
      0,
    );

    try {
      await prisma.$transaction(async (tx) => {
        for (const line of lines) {
          const level = await tx.stockLevel.updateMany({
            where: {
              organizationId: org.id,
              productId: line.product.id,
              warehouseId: defaultWarehouse.id,
              quantity: { gte: line.quantity },
            },
            data: { quantity: { decrement: line.quantity } },
          });
          if (level.count === 0) {
            throw new Error(`insufficient stock for ${line.product.sku}`);
          }
          const { count } = await tx.product.updateMany({
            where: {
              id: line.product.id,
              organizationId: org.id,
              archivedAt: null,
              stock: { gte: line.quantity },
            },
            data: { stock: { decrement: line.quantity } },
          });
          if (count === 0) {
            throw new Error(`insufficient stock for ${line.product.sku}`);
          }
        }
        const order = await tx.salesOrder.create({
          data: {
            organizationId: org.id,
            customerId: spec.customer.id,
            customerName: spec.customer.name,
            warehouseId: defaultWarehouse.id,
            status: 'CONFIRMED',
            total: (totalCents / 100).toFixed(2),
            idempotencyKey: spec.key,
            items: {
              create: lines.map((line) => ({
                productId: line.product.id,
                productName: line.product.name,
                sku: line.product.sku,
                unitPrice: Number(line.product.unitPrice).toFixed(2),
                costPrice: Number(line.product.costPrice ?? 0).toFixed(2),
                quantity: line.quantity,
                lineTotal: (
                  (Math.round(Number(line.product.unitPrice) * 100) *
                    line.quantity) /
                  100
                ).toFixed(2),
              })),
            },
          },
        });
        await tx.stockMovement.createMany({
          data: lines.map((line) => ({
            organizationId: org.id,
            productId: line.product.id,
            warehouseId: defaultWarehouse.id,
            quantity: -line.quantity,
            reason: `Sales order ${order.id.slice(0, 8)}`,
          })),
        });
      });
    } catch (error) {
      // A demo database whose stock was manually depleted must not stop
      // the container from starting; skip this seed order instead.
      console.warn(
        `Skipping ${spec.key}: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  // Demo supplier + one APPROVED purchase order awaiting receipt.
  let supplier = await prisma.supplier.findFirst({
    where: { organizationId: org.id, name: 'Atlas Fournitures SARL' },
  });
  if (!supplier) {
    supplier = await prisma.supplier.create({
      data: {
        organizationId: org.id,
        name: 'Atlas Fournitures SARL',
        email: 'contact@atlas-fournitures.example.com',
        phone: '+212 5 24 00 00 10',
        address: 'Zone industrielle Sidi Ghanem, Marrakech',
        ice: '002345678000091',
      },
    });
  }
  const existingPo = await prisma.purchaseOrder.findFirst({
    where: { organizationId: org.id, supplierId: supplier.id },
    select: { id: true },
  });
  if (!existingPo) {
    const poLines = [
      { sku: 'MOU-002', quantity: 20, unitCost: 110 },
      { sku: 'KEY-003', quantity: 10, unitCost: 280 },
    ]
      .map((line) => ({ ...line, product: productBySku.get(line.sku)! }))
      .filter((line) => line.product);
    if (poLines.length > 0) {
      const total = poLines.reduce(
        (sum, line) => sum + line.quantity * line.unitCost,
        0,
      );
      await prisma.purchaseOrder.create({
        data: {
          organizationId: org.id,
          supplierId: supplier.id,
          supplierName: supplier.name,
          status: 'APPROVED',
          total: total.toFixed(2),
          createdById: demoUser.id,
          approvedById: demoUser.id,
          items: {
            create: poLines.map((line) => ({
              productId: line.product.id,
              productName: line.product.name,
              sku: line.product.sku,
              quantity: line.quantity,
              receivedQty: 0,
              unitCost: line.unitCost.toFixed(2),
              lineTotal: (line.quantity * line.unitCost).toFixed(2),
            })),
          },
        },
      });
    }
  }

  // Invoice for the first seed order, if it exists and has none yet.
  const seedOrder = await prisma.salesOrder.findFirst({
    where: { organizationId: org.id, idempotencyKey: 'seed-order-1' },
    include: {
      items: true,
      customer: {
        select: { name: true, email: true, phone: true, address: true },
      },
    },
  });
  if (seedOrder) {
    const activeInvoice = await prisma.invoice.findFirst({
      where: {
        organizationId: org.id,
        orderId: seedOrder.id,
        status: { not: 'CANCELLED' },
      },
      select: { id: true },
    });
    if (!activeInvoice) {
      let subtotalCents = 0;
      let tvaCents = 0;
      const lines = seedOrder.items.map((item) => {
        const taxRate = productBySku.get(item.sku)?.taxRate ?? 20;
        const lineHtCents =
          Math.round(Number(item.unitPrice) * 100) * item.quantity;
        const lineTvaCents = Math.round((lineHtCents * taxRate) / 100);
        subtotalCents += lineHtCents;
        tvaCents += lineTvaCents;
        return {
          productId: item.productId,
          productName: item.productName,
          sku: item.sku,
          quantity: item.quantity,
          unitPrice: Number(item.unitPrice).toFixed(2),
          taxRate,
          lineHt: (lineHtCents / 100).toFixed(2),
          lineTva: (lineTvaCents / 100).toFixed(2),
          lineTtc: ((lineHtCents + lineTvaCents) / 100).toFixed(2),
        };
      });
      const issuedAt = new Date();
      const year = issuedAt.getUTCFullYear();
      const counter = await prisma.invoiceCounter.upsert({
        where: { organizationId_year: { organizationId: org.id, year } },
        create: { organizationId: org.id, year, lastNumber: 1 },
        update: { lastNumber: { increment: 1 } },
      });
      await prisma.invoice.create({
        data: {
          organizationId: org.id,
          orderId: seedOrder.id,
          number: `FAC-${year}-${String(counter.lastNumber).padStart(4, '0')}`,
          issuedAt,
          dueDate: new Date(issuedAt.getTime() + 30 * 24 * 60 * 60 * 1000),
          status: 'ISSUED',
          subtotalHt: (subtotalCents / 100).toFixed(2),
          totalTva: (tvaCents / 100).toFixed(2),
          totalTtc: ((subtotalCents + tvaCents) / 100).toFixed(2),
          customerSnapshot: {
            name: seedOrder.customer?.name ?? seedOrder.customerName,
            email: seedOrder.customer?.email ?? null,
            phone: seedOrder.customer?.phone ?? null,
            address: seedOrder.customer?.address ?? null,
          },
          orgSnapshot: {
            name: org.name,
            legalName: org.legalName ?? null,
            ice: org.ice ?? null,
            taxId: org.taxId ?? null,
            rc: org.rc ?? null,
            address: org.address ?? null,
            phone: org.phone ?? null,
          },
          lines: lines as never,
        },
      });
    }
  }

  // One demo customer return (round 4): 1 of the 2 mice from
  // seed-order-1 comes back resellable, credited against its invoice.
  // Applied once — if the seed order already has any return, the seed
  // leaves returns (and stock) untouched, so re-runs never restock
  // twice. Stock level + cached total + ledger move together.
  if (seedOrder) {
    const existingReturn = await prisma.customerReturn.findFirst({
      where: { organizationId: org.id, orderId: seedOrder.id },
      select: { id: true },
    });
    const mouseItem = seedOrder.items.find((item) => item.sku === 'MOU-002');
    if (!existingReturn && mouseItem && mouseItem.quantity >= 1) {
      const warehouseId = seedOrder.warehouseId ?? defaultWarehouse.id;
      const warehouse = await prisma.warehouse.findFirst({
        where: { id: warehouseId, organizationId: org.id },
        select: { id: true, name: true },
      });
      const activeInvoice = await prisma.invoice.findFirst({
        where: {
          organizationId: org.id,
          orderId: seedOrder.id,
          status: { not: 'CANCELLED' },
        },
        select: { id: true },
        orderBy: { issuedAt: 'desc' },
      });
      const taxRate = productBySku.get('MOU-002')?.taxRate ?? 20;
      const lineHtCents = Math.round(Number(mouseItem.unitPrice) * 100);
      const lineTvaCents = Math.round((lineHtCents * taxRate) / 100);
      const confirmedAt = new Date();
      const year = confirmedAt.getUTCFullYear();
      await prisma.$transaction(async (tx) => {
        const counter = await tx.customerReturnCounter.upsert({
          where: { organizationId_year: { organizationId: org.id, year } },
          create: { organizationId: org.id, year, lastNumber: 1 },
          update: { lastNumber: { increment: 1 } },
        });
        const number = `RET-${year}-${String(counter.lastNumber).padStart(4, '0')}`;
        await tx.customerReturn.create({
          data: {
            organizationId: org.id,
            orderId: seedOrder.id,
            invoiceId: activeInvoice?.id ?? null,
            customerId: seedOrder.customerId,
            customerName: seedOrder.customerName,
            warehouseId: warehouse?.id ?? warehouseId,
            warehouseName: warehouse?.name ?? null,
            number,
            status: 'CONFIRMED',
            reason: 'Retour client (démo)',
            subtotalHt: (lineHtCents / 100).toFixed(2),
            totalTva: (lineTvaCents / 100).toFixed(2),
            totalTtc: ((lineHtCents + lineTvaCents) / 100).toFixed(2),
            customerSnapshot: {
              name: seedOrder.customer?.name ?? seedOrder.customerName,
              email: seedOrder.customer?.email ?? null,
              phone: seedOrder.customer?.phone ?? null,
              address: seedOrder.customer?.address ?? null,
            },
            orgSnapshot: {
              name: org.name,
              legalName: org.legalName ?? null,
              ice: org.ice ?? null,
              taxId: org.taxId ?? null,
              rc: org.rc ?? null,
              address: org.address ?? null,
              phone: org.phone ?? null,
            },
            createdById: demoUser.id,
            confirmedAt,
            items: {
              create: [
                {
                  orderItemId: mouseItem.id,
                  productId: mouseItem.productId,
                  productName: mouseItem.productName,
                  sku: mouseItem.sku,
                  condition: 'RESELLABLE',
                  quantity: 1,
                  unitPrice: Number(mouseItem.unitPrice).toFixed(2),
                  costPrice: Number(mouseItem.costPrice ?? 0).toFixed(2),
                  taxRate,
                  lineHt: (lineHtCents / 100).toFixed(2),
                  lineTva: (lineTvaCents / 100).toFixed(2),
                  lineTtc: ((lineHtCents + lineTvaCents) / 100).toFixed(2),
                },
              ],
            },
          },
        });
        await tx.stockLevel.upsert({
          where: {
            productId_warehouseId: {
              productId: mouseItem.productId,
              warehouseId,
            },
          },
          create: {
            organizationId: org.id,
            productId: mouseItem.productId,
            warehouseId,
            quantity: 1,
          },
          update: { quantity: { increment: 1 } },
        });
        await tx.product.updateMany({
          where: { id: mouseItem.productId, organizationId: org.id },
          data: { stock: { increment: 1 } },
        });
        await tx.stockMovement.create({
          data: {
            organizationId: org.id,
            productId: mouseItem.productId,
            warehouseId,
            quantity: 1,
            reason: `Customer return ${number}`,
          },
        });
      });
    }
  }

  // Evaluate low-stock alerts for the demo catalogue (same dedupe keys
  // as AlertsService; the API re-evaluates on dashboard reads anyway).
  const demoProducts = await prisma.product.findMany({
    where: { organizationId: org.id, archivedAt: null },
    select: { id: true, name: true, sku: true, stock: true, reorderLevel: true },
  });
  for (const product of demoProducts) {
    if (product.stock > product.reorderLevel) continue;
    const dedupeKey = `low-stock:${product.id}`;
    const existing = await prisma.notification.findUnique({
      where: { organizationId_dedupeKey: { organizationId: org.id, dedupeKey } },
      select: { resolvedAt: true },
    });
    await prisma.notification.upsert({
      where: { organizationId_dedupeKey: { organizationId: org.id, dedupeKey } },
      create: {
        organizationId: org.id,
        type: 'LOW_STOCK',
        severity: 'warning',
        entityType: 'product',
        entityId: product.id,
        dedupeKey,
        params: {
          productId: product.id,
          name: product.name,
          sku: product.sku,
          stock: product.stock,
          reorderLevel: product.reorderLevel,
        },
      },
      update: {
        params: {
          productId: product.id,
          name: product.name,
          sku: product.sku,
          stock: product.stock,
          reorderLevel: product.reorderLevel,
        },
        ...(existing?.resolvedAt ? { resolvedAt: null, readAt: null } : {}),
      },
    });
  }

  // Fictional demo expenses (treasury), idempotent by label.
  const expenseSpecs = [
    { category: 'RENT', label: 'Loyer du dépôt (démo)', amount: 8500, daysAgo: 5, paymentMethod: 'BANK' },
    { category: 'SALARIES', label: 'Salaires équipe (démo)', amount: 24000, daysAgo: 3, paymentMethod: 'BANK' },
    { category: 'UTILITIES', label: 'Électricité et eau (démo)', amount: 1240, daysAgo: 8, paymentMethod: 'BANK' },
    { category: 'TRANSPORT', label: 'Transport livraisons (démo)', amount: 860, daysAgo: 2, paymentMethod: 'CASH' },
    { category: 'MARKETING', label: 'Publicité réseaux sociaux (démo)', amount: 1500, daysAgo: 12, paymentMethod: 'CARD' },
    { category: 'TAXES', label: 'Taxe professionnelle (démo)', amount: 3200, daysAgo: 20, paymentMethod: 'BANK' },
  ] as const;
  for (const spec of expenseSpecs) {
    const existing = await prisma.expense.findFirst({
      where: { organizationId: org.id, label: spec.label },
      select: { id: true },
    });
    if (!existing) {
      await prisma.expense.create({
        data: {
          organizationId: org.id,
          category: spec.category,
          label: spec.label,
          amount: spec.amount.toFixed(2),
          date: new Date(Date.now() - spec.daysAgo * 24 * 60 * 60 * 1000),
          paymentMethod: spec.paymentMethod,
          createdById: demoUser.id,
        },
      });
    }
  }

  // One demo promo code (v0.6). Upsert on the unique
  // (organizationId, code) pair with an empty update: created when
  // missing (including on databases seeded before promos existed),
  // never duplicated and never overwritten on re-seed (an
  // edited/deactivated code stays as-is).
  const demoPromo = await prisma.promoCode.upsert({
    where: {
      organizationId_code: { organizationId: org.id, code: 'BIENVENUE10' },
    },
    update: {},
    create: {
      organizationId: org.id,
      code: 'BIENVENUE10',
      type: 'PERCENT',
      value: '10.00',
      active: true,
    },
  });
  console.log(
    `Demo seed: promo ${demoPromo.code} present for organization ${org.slug}.`,
  );

  // Fictional demo employees (v0.6 HR/payroll), idempotent by email
  // within the demo org; existing rows (including demo edits to
  // salary/position) are left untouched.
  const employeeSpecs = [
    {
      firstName: 'Khadija',
      lastName: 'Mansouri',
      email: 'khadija.mansouri@example.com',
      phone: '+212 6 61 00 00 11',
      position: 'Responsable des opérations',
      department: 'Opérations',
      hireDate: new Date(Date.UTC(2023, 0, 15)),
      baseSalary: '12000.00',
      dependents: 3,
    },
    {
      firstName: 'Yassine',
      lastName: 'El Amrani',
      email: 'yassine.elamrani@example.com',
      phone: '+212 6 61 00 00 12',
      position: 'Comptable',
      department: 'Finance',
      hireDate: new Date(Date.UTC(2024, 2, 1)),
      baseSalary: '8500.00',
      dependents: 2,
    },
    {
      firstName: 'Omar',
      lastName: 'Benjelloun',
      email: 'omar.benjelloun@example.com',
      phone: '+212 6 61 00 00 13',
      position: 'Commercial',
      department: 'Ventes',
      hireDate: new Date(Date.UTC(2024, 8, 2)),
      baseSalary: '6200.00',
      dependents: 0,
    },
  ];
  const demoEmployees = [];
  for (const spec of employeeSpecs) {
    const existing = await prisma.employee.findFirst({
      where: { organizationId: org.id, email: spec.email },
    });
    demoEmployees.push(
      existing ??
        (await prisma.employee.create({
          data: { organizationId: org.id, contractType: 'CDI', ...spec },
        })),
    );
  }

  // A few attendance rows for the current month: the last three
  // weekdays up to today (UTC, date-only semantics). Upsert with an
  // empty update, so re-seeds and demo edits are never overwritten.
  const attendanceDays: Date[] = [];
  for (let offset = 0; attendanceDays.length < 3 && offset < 10; offset += 1) {
    const now = new Date();
    const day = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset),
    );
    if (day.getUTCMonth() !== now.getUTCMonth()) break;
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6) attendanceDays.push(day);
  }
  for (const [index, employee] of demoEmployees.entries()) {
    for (const [dayIndex, date] of attendanceDays.entries()) {
      await prisma.attendance.upsert({
        where: { employeeId_date: { employeeId: employee.id, date } },
        update: {},
        create: {
          organizationId: org.id,
          employeeId: employee.id,
          date,
          // One absence in the demo data so payroll has something to
          // prorate; everyone else is present.
          status: index === 2 && dayIndex === attendanceDays.length - 1 ? 'ABSENT' : 'PRESENT',
        },
      });
    }
  }

  console.log('Demo seed ready: demo@nexora.local / Demo1234! (local demo only)');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
