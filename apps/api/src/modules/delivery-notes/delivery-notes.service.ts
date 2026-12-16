import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService, TenantTx } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import {
  AuthContext,
  canSeeFinance,
  customerSnapshotForRole,
  isUniqueConstraintError,
  normalizePagination,
  Page,
  Role,
  toPage,
} from '../common/common';
import {
  CreateDeliveryNoteDto,
  DeliverDeliveryNoteDto,
  DeliveryNoteStatus,
} from './delivery-notes.dto';
import { generateDeliveryNotePdf } from './delivery-notes.pdf';
import { ensureDefaultWarehouse, resolveWarehouse } from '../stock/stock-helpers';

/** Serialise a delivery note; items carry quantities, never prices. */
export function deliveryNoteView(note: Record<string, unknown>, role?: Role) {
  return {
    id: note.id,
    organizationId: note.organizationId,
    orderId: note.orderId,
    number: note.number,
    status: note.status,
    warehouseId: note.warehouseId ?? null,
    warehouseName: note.warehouseName ?? null,
    customerName: note.customerName,
    recipientName: canSeeFinance(role) ? note.recipientName : null,
    // VIEWER: delivery address / recipient are customer data.
    deliveryAddress: canSeeFinance(role)
      ? (note.deliveryAddress ?? null)
      : null,
    deliveryDate: note.deliveryDate ?? null,
    deliveredAt: note.deliveredAt ?? null,
    receivedBy: canSeeFinance(role) ? (note.receivedBy ?? null) : null,
    items: note.items,
    customerSnapshot: customerSnapshotForRole(
      note.customerSnapshot,
      role,
      note.customerName,
    ),
    orgSnapshot: note.orgSnapshot,
    createdById: note.createdById,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt ?? note.createdAt,
  };
}

/**
 * Delivery notes (bons de livraison): exactly one per confirmed
 * order, numbered BL-YYYY-NNNN from a per-organization/year counter
 * incremented inside the same transaction (the invoice pattern).
 * Creating for an order that already has a note returns the existing
 * note (idempotent-ish, HTTP 200) instead of minting a new number —
 * including a CANCELLED note: the 1:1 record is the history.
 * Warehouse, customer and items are frozen snapshots without prices.
 */
@Injectable()
export class DeliveryNotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService = new AuditService(prisma),
  ) {}

  async list(
    organizationId: string,
    status?: DeliveryNoteStatus,
    role?: Role,
    options: { limit?: number; offset?: number } = {},
  ): Promise<Page<ReturnType<typeof deliveryNoteView>>> {
    const { limit, offset } = normalizePagination(options.limit, options.offset);
    const where = { organizationId, ...(status ? { status } : {}) };
    const { notes, total } = await this.prisma.withOrganization(
      organizationId,
      async (tx) => {
        const notes = await tx.deliveryNote.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          take: limit,
          skip: offset,
        });
        const total =
          typeof tx.deliveryNote.count === 'function'
            ? await tx.deliveryNote.count({ where })
            : offset + notes.length;
        return { notes, total };
      },
    );
    return toPage(
      notes.map((n) => deliveryNoteView(n as never, role)),
      total,
      limit,
      offset,
    );
  }

  private async findInOrg(tx: TenantTx, organizationId: string, id: string) {
    const note = await tx.deliveryNote.findFirst({
      where: { id, organizationId },
    });
    if (!note) throw new NotFoundException('Delivery note not found.');
    return note;
  }

  async get(organizationId: string, id: string, role?: Role) {
    const note = await this.prisma.withOrganization(organizationId, (tx) =>
      this.findInOrg(tx, organizationId, id),
    );
    return deliveryNoteView(note as never, role);
  }

  async createForOrder(
    auth: AuthContext,
    orderId: string,
    dto: CreateDeliveryNoteDto,
  ) {
    // One retry: a concurrent first-note-of-the-year can race the
    // counter row creation (P2002) or serializable snapshot (P2034);
    // a concurrent create for the same order hits the orderId unique
    // and the retry returns the winner as the existing note.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.createOnce(auth, orderId, dto);
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (attempt === 0 && (isUniqueConstraintError(error) || code === 'P2034')) {
          continue;
        }
        throw error;
      }
    }
    throw new Error('unreachable');
  }

  private async createOnce(
    auth: AuthContext,
    orderId: string,
    dto: CreateDeliveryNoteDto,
  ) {
    const { note, created } = await this.prisma.withOrganization(
      auth.organizationId,
      async (tx) => {
        const order = await tx.salesOrder.findFirst({
          where: { id: orderId, organizationId: auth.organizationId },
          include: {
            items: true,
            customer: {
              select: { name: true, email: true, phone: true, address: true },
            },
          },
        });
        if (!order) throw new NotFoundException('Order not found.');
        if (order.status !== 'CONFIRMED') {
          throw new BadRequestException(
            'Only confirmed orders can have a delivery note.',
          );
        }
        const existing = await tx.deliveryNote.findFirst({
          where: { organizationId: auth.organizationId, orderId: order.id },
        });
        if (existing) return { note: existing, created: false };

        const organization = await tx.organization.findUnique({
          where: { id: auth.organizationId },
        });
        if (!organization) {
          throw new NotFoundException('Organization not found.');
        }

        // Warehouse: explicit override, else the order's fulfilment
        // warehouse (even if since archived — snapshot its name),
        // else the default warehouse for pre-round-2 orders.
        let warehouse: { id: string; name: string } | null = null;
        if (dto.warehouseId) {
          warehouse = await resolveWarehouse(
            tx,
            auth.organizationId,
            dto.warehouseId,
          );
        } else if (order.warehouseId) {
          warehouse =
            (await tx.warehouse.findFirst({
              where: { id: order.warehouseId, organizationId: auth.organizationId },
            })) ?? null;
        }
        if (!warehouse) {
          warehouse = await ensureDefaultWarehouse(tx, auth.organizationId);
        }

        const deliveryDate = dto.deliveryDate
          ? new Date(dto.deliveryDate)
          : null;
        if (deliveryDate && Number.isNaN(deliveryDate.getTime())) {
          throw new BadRequestException('deliveryDate is not a valid date.');
        }

        const year = new Date().getUTCFullYear();
        const counter = await tx.deliveryNoteCounter.upsert({
          where: {
            organizationId_year: {
              organizationId: auth.organizationId,
              year,
            },
          },
          create: { organizationId: auth.organizationId, year, lastNumber: 1 },
          update: { lastNumber: { increment: 1 } },
        });
        const number = `BL-${year}-${String(counter.lastNumber).padStart(4, '0')}`;

        const createdNote = await tx.deliveryNote.create({
          data: {
            organizationId: auth.organizationId,
            orderId: order.id,
            number,
            status: 'PREPARED',
            warehouseId: warehouse.id,
            warehouseName: warehouse.name,
            customerName: order.customerName,
            recipientName: dto.recipientName ?? order.customerName,
            deliveryAddress:
              dto.deliveryAddress ?? order.customer?.address ?? null,
            deliveryDate,
            items: order.items.map((item) => ({
              productId: item.productId,
              productName: item.productName,
              sku: item.sku,
              quantity: item.quantity,
            })) as never,
            customerSnapshot: {
              name: order.customer?.name ?? order.customerName,
              email: order.customer?.email ?? null,
              phone: order.customer?.phone ?? null,
              address: order.customer?.address ?? null,
            } as never,
            orgSnapshot: {
              name: organization.name,
              legalName: organization.legalName ?? null,
              ice: organization.ice ?? null,
              taxId: organization.taxId ?? null,
              rc: organization.rc ?? null,
              address: organization.address ?? null,
              phone: organization.phone ?? null,
            } as never,
            createdById: auth.userId,
          },
        });
        await this.audit.recordFor(
          auth,
          auth.organizationId,
          'delivery_note.create',
          'delivery_note',
          createdNote.id,
          { number: createdNote.number, orderId },
          tx,
        );
        return { note: createdNote, created: true };
      },
      { isolationLevel: 'Serializable' },
    );
    return { note: deliveryNoteView(note as never), created };
  }

  /** Mark delivered (MEMBER+). Idempotent when already DELIVERED. */
  async deliver(auth: AuthContext, id: string, dto: DeliverDeliveryNoteDto) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await this.findInOrg(tx, auth.organizationId, id);
      if (existing.status === 'DELIVERED') {
        return deliveryNoteView(existing as never);
      }
      if (existing.status === 'CANCELLED') {
        throw new BadRequestException(
          'A cancelled delivery note cannot be delivered.',
        );
      }
      const { count } = await tx.deliveryNote.updateMany({
        where: { id, organizationId: auth.organizationId, status: 'PREPARED' },
        data: {
          status: 'DELIVERED',
          deliveredAt: new Date(),
          receivedBy: dto.receivedBy,
        },
      });
      if (count === 0) {
        return deliveryNoteView(
          (await this.findInOrg(tx, auth.organizationId, id)) as never,
        );
      }
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'delivery_note.deliver',
        'delivery_note',
        id,
        { number: existing.number, receivedBy: dto.receivedBy },
        tx,
      );
      return deliveryNoteView(
        (await this.findInOrg(tx, auth.organizationId, id)) as never,
      );
    });
  }

  /** Cancel (ADMIN+). A delivered note is final. */
  async cancel(auth: AuthContext, id: string) {
    return this.prisma.withOrganization(auth.organizationId, async (tx) => {
      const existing = await this.findInOrg(tx, auth.organizationId, id);
      if (existing.status === 'CANCELLED') {
        return deliveryNoteView(existing as never);
      }
      if (existing.status === 'DELIVERED') {
        throw new BadRequestException(
          'A delivered delivery note cannot be cancelled.',
        );
      }
      await tx.deliveryNote.updateMany({
        where: { id, organizationId: auth.organizationId, status: 'PREPARED' },
        data: { status: 'CANCELLED' },
      });
      await this.audit.recordFor(
        auth,
        auth.organizationId,
        'delivery_note.cancel',
        'delivery_note',
        id,
        { number: existing.number },
        tx,
      );
      return deliveryNoteView(
        (await this.findInOrg(tx, auth.organizationId, id)) as never,
      );
    });
  }

  async pdf(organizationId: string, id: string, locale: 'fr' | 'en' = 'fr') {
    const note = await this.prisma.withOrganization(organizationId, (tx) =>
      this.findInOrg(tx, organizationId, id),
    );
    const buffer = await generateDeliveryNotePdf(
      {
        number: note.number,
        status: note.status,
        deliveryDate: note.deliveryDate ?? null,
        deliveredAt: note.deliveredAt ?? null,
        recipientName: note.recipientName,
        deliveryAddress: note.deliveryAddress ?? null,
        warehouseName: note.warehouseName ?? null,
        receivedBy: note.receivedBy ?? null,
        customerSnapshot: (note.customerSnapshot ?? {}) as Record<
          string,
          unknown
        >,
        orgSnapshot: (note.orgSnapshot ?? {}) as Record<string, unknown>,
        items: (note.items ?? []) as Record<string, unknown>[],
      },
      locale,
    );
    const safeNumber = note.number.replace(/[^A-Za-z0-9-]/g, '');
    return { buffer, filename: `delivery-note-${safeNumber}.pdf` };
  }
}
