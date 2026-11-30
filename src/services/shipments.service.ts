import { Prisma, ShipmentStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { assertAssignableUser, can, CrmActor, pageMeta } from "./crmAccess";
import { nextNumber } from "./numbering.service";
import { lockStock, pickItems } from "./orders.service";
import {
  eventSelect,
  formatClientShipment,
  formatEvent,
  formatShipment,
  formatShipmentDetail,
  shipmentDetailSelect,
  shipmentSelect,
  viewMode,
  viewScope,
  workScope,
} from "./shipmentFormat";

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

/**
 * Shipments: pending -> packed -> shipped -> delivered (see
 * shipmentStatus.service for the moves). One shipment per order, numbered
 * SHP-YYYY-NNNN in the creating transaction. Deleting one (pending or
 * packed only) releases the items it picked.
 */

export interface CreateShipmentInput {
  orderId: number;
  carrier?: string | null;
  trackingNumber?: string | null;
  assignedToId?: number | null;
  expectedDeliveryAt?: Date | null;
  warehouseId?: number | null;
  notes?: string | null;
}

export type UpdateShipmentInput = Partial<Omit<CreateShipmentInput, "orderId" | "warehouseId">>;

export interface ListShipmentsParams {
  search?: string;
  status?: ShipmentStatus;
  carrier?: string;
  assignedToId?: number | "unassigned";
  companyId?: number;
  orderId?: number;
  delayed?: boolean;
  from?: Date;
  /** Exclusive upper bound. */
  to?: Date;
  sort: "createdAt" | "expectedDeliveryAt" | "shipmentNumber" | "status";
  direction?: "asc" | "desc";
  page: number;
  perPage: number;
}

export interface BoardParams {
  search?: string;
  assignedToId?: number | "unassigned";
  carrier?: string;
  deliveredDays: number;
}

function invalid(field: string, message: string): never {
  throw ApiError.unprocessable("Validation failed", { [field]: [message] });
}

function searchFilter(search?: string): Prisma.ShipmentWhereInput {
  if (!search) return {};
  const contains = { contains: search, mode: "insensitive" as const };
  return {
    OR: [
      { shipmentNumber: contains },
      { trackingNumber: contains },
      { order: { orderNumber: contains } },
      { company: { name: contains } },
    ],
  };
}

const assigneeFilter = (assignedToId?: number | "unassigned"): Prisma.ShipmentWhereInput =>
  assignedToId === undefined ? {} : { assignedToId: assignedToId === "unassigned" ? null : assignedToId };

const carrierFilter = (carrier?: string): Prisma.ShipmentWhereInput =>
  carrier ? { carrier: { equals: carrier, mode: "insensitive" } } : {};

export async function getShipmentDetail(id: number, db: Db = prisma) {
  const row = await db.shipment.findUnique({ where: { id }, select: shipmentDetailSelect });
  if (!row) throw ApiError.notFound("Shipment not found");
  return formatShipmentDetail(row);
}

/** The shipment if the user may change it; 404 otherwise. */
export async function findWorkable(actor: CrmActor, id: number, db: Db = prisma) {
  const row = await db.shipment.findFirst({ where: { AND: [workScope(actor), { id }] }, select: shipmentSelect });
  if (!row) throw ApiError.notFound("Shipment not found");
  return row;
}

export async function listShipments(actor: CrmActor, params: ListShipmentsParams) {
  const mode = viewMode(actor);
  const where: Prisma.ShipmentWhereInput = {
    AND: [
      await viewScope(actor, mode),
      searchFilter(params.search),
      params.status ? { status: params.status } : {},
      carrierFilter(params.carrier),
      assigneeFilter(params.assignedToId),
      params.companyId ? { companyId: params.companyId } : {},
      params.orderId ? { orderId: params.orderId } : {},
      params.delayed !== undefined ? { isDelayed: params.delayed } : {},
      params.from || params.to ? { createdAt: { gte: params.from, lt: params.to } } : {},
    ],
  };
  const direction = params.direction ?? "desc";
  const first =
    params.sort === "expectedDeliveryAt"
      ? { expectedDeliveryAt: { sort: direction, nulls: "last" as const } }
      : { [params.sort]: direction };

  const [total, rows] = await Promise.all([
    prisma.shipment.count({ where }),
    prisma.shipment.findMany({
      where,
      select: shipmentSelect,
      orderBy: [first, { id: direction }],
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);

  const format = mode === "own" ? formatClientShipment : (row: (typeof rows)[number]) => formatShipment(row);
  return { shipments: rows.map(format), meta: pageMeta(params.page, params.perPage, total) };
}

/** Distinct carriers on the shipments the user can see. */
export async function listCarriers(actor: CrmActor) {
  const rows = await prisma.shipment.findMany({
    where: { AND: [await viewScope(actor), { carrier: { not: null } }] },
    select: { carrier: true },
    distinct: ["carrier"],
    orderBy: { carrier: "asc" },
  });
  return rows.map((row) => row.carrier as string);
}

/** Fulfilment board: all four columns; delivered only for the last `deliveredDays`. */
export async function getBoard(actor: CrmActor, params: BoardParams) {
  const base: Prisma.ShipmentWhereInput[] = [
    workScope(actor),
    searchFilter(params.search),
    assigneeFilter(params.assignedToId),
    carrierFilter(params.carrier),
  ];
  const since = new Date(Date.now() - params.deliveredDays * 24 * 60 * 60 * 1000);

  const columns = await Promise.all(
    (["pending", "packed", "shipped", "delivered"] as const).map(async (status) => {
      const rows = await prisma.shipment.findMany({
        where: { AND: [...base, { status }, status === "delivered" ? { deliveredAt: { gte: since } } : {}] },
        select: shipmentSelect,
        orderBy:
          status === "delivered"
            ? [{ deliveredAt: "desc" }, { id: "desc" }]
            : [{ expectedDeliveryAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }],
      });
      return { status, shipments: rows.map((row) => formatShipment(row)), count: rows.length };
    })
  );
  return { columns };
}

export async function getShipment(actor: CrmActor, id: number) {
  const mode = viewMode(actor);
  const scope = await viewScope(actor, mode);
  if (mode === "own") {
    const row = await prisma.shipment.findFirst({ where: { AND: [scope, { id }] }, select: shipmentSelect });
    if (!row) throw ApiError.notFound("Shipment not found");
    return formatClientShipment(row);
  }
  const row = await prisma.shipment.findFirst({ where: { AND: [scope, { id }] }, select: shipmentDetailSelect });
  if (!row) throw ApiError.notFound("Shipment not found");
  return formatShipmentDetail(row);
}

/** Oldest first. Client users see status and delay events only, without notes or names. */
export async function getTimeline(actor: CrmActor, id: number) {
  const mode = viewMode(actor);
  const visible = await prisma.shipment.findFirst({ where: { AND: [await viewScope(actor, mode), { id }] }, select: { id: true } });
  if (!visible) throw ApiError.notFound("Shipment not found");

  const rows = await prisma.shipmentEvent.findMany({
    where: { shipmentId: id, ...(mode === "own" ? { type: { in: ["status_change", "delay_flagged", "delay_cleared"] } } : {}) },
    select: eventSelect,
    orderBy: [{ at: "asc" }, { id: "asc" }],
  });
  const events = rows.map(formatEvent);
  return mode === "own" ? events.map((event) => ({ ...event, note: null, user: null })) : events;
}

async function assigneeName(userId: number) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  return user?.name ?? `user #${userId}`;
}

/**
 * From a confirmed order the shipment picks in-stock items for every line
 * (they stay in stock until shipped); from a fulfilled order it carries
 * the items the order sold.
 */
export async function createShipment(input: CreateShipmentInput, userId: number) {
  await assertAssignableUser(input.assignedToId, "assignedToId");
  const warehouseId = input.warehouseId ?? null;
  if (warehouseId) {
    const warehouse = await prisma.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true } });
    if (!warehouse) invalid("warehouseId", "Warehouse does not exist");
  }
  const assignedNote = input.assignedToId ? `Assigned to ${await assigneeName(input.assignedToId)}` : null;

  return prisma.$transaction(
    async (tx) => {
      // Serialises with order fulfil / cancel and other shipments' picking.
      await lockStock(tx);
      const order = await tx.order.findUnique({
        where: { id: input.orderId },
        select: {
          status: true,
          companyId: true,
          lines: { select: { productId: true, quantity: true, itemIds: true }, orderBy: { id: "asc" } },
        },
      });
      if (!order) invalid("orderId", "Order does not exist");
      if (order.status !== "confirmed" && order.status !== "fulfilled") {
        throw ApiError.unprocessable(`Only confirmed or fulfilled orders can be shipped (this one is ${order.status})`);
      }
      const existing = await tx.shipment.findFirst({ where: { orderId: input.orderId }, select: { shipmentNumber: true } });
      if (existing) throw ApiError.conflict(`Order already has shipment ${existing.shipmentNumber}`);

      const stockOnShip = order.status === "confirmed";
      const items: { itemId: number; productId: number }[] = [];
      if (stockOnShip) {
        const taken = new Set<number>();
        const errors: Record<string, string[]> = {};
        for (const [index, line] of order.lines.entries()) {
          const picked = await pickItems(tx, line.productId, line.quantity, warehouseId, taken);
          if (picked.length < line.quantity) errors[`lines.${index}`] = [`Only ${picked.length} in stock`];
          for (const item of picked) {
            taken.add(item.id);
            items.push({ itemId: item.id, productId: line.productId });
          }
        }
        if (Object.keys(errors).length) throw ApiError.unprocessable("Not enough stock", errors);
      } else {
        for (const line of order.lines) line.itemIds.forEach((itemId) => items.push({ itemId, productId: line.productId }));
      }

      const shipment = await tx.shipment.create({
        data: {
          shipmentNumber: await nextNumber(tx, "SHP", new Date().getFullYear()),
          orderId: input.orderId,
          companyId: order.companyId,
          carrier: input.carrier ?? null,
          trackingNumber: input.trackingNumber ?? null,
          assignedToId: input.assignedToId ?? null,
          expectedDeliveryAt: input.expectedDeliveryAt ?? null,
          warehouseId,
          notes: input.notes ?? null,
          stockOnShip,
          createdById: userId,
          items: { createMany: { data: items } },
        },
        select: { id: true },
      });
      await tx.shipmentEvent.createMany({
        data: [
          { shipmentId: shipment.id, type: "created" as const, toStatus: "pending" as const, userId },
          ...(assignedNote ? [{ shipmentId: shipment.id, type: "assigned" as const, note: assignedNote, userId }] : []),
        ],
      });
      return getShipmentDetail(shipment.id, tx);
    },
    { timeout: 30000 }
  );
}

const STAFF_FIELDS = ["notes", "trackingNumber", "carrier"];

/** shipments.manage edits everything; staff (update_status) only notes, tracking and carrier on their shipments. */
export async function updateShipment(actor: CrmActor, id: number, input: UpdateShipmentInput) {
  const existing = await findWorkable(actor, id);
  if (!can(actor, "shipments.manage")) {
    const other = Object.entries(input).filter(([key, value]) => value !== undefined && !STAFF_FIELDS.includes(key));
    if (other.length) throw ApiError.forbidden("You can only change the notes, tracking number and carrier of a shipment");
  }

  const reassigned = input.assignedToId !== undefined && input.assignedToId !== existing.assignedToId;
  if (reassigned) await assertAssignableUser(input.assignedToId, "assignedToId");
  const note = reassigned ? (input.assignedToId ? `Assigned to ${await assigneeName(input.assignedToId)}` : "Unassigned") : null;

  return prisma.$transaction(async (tx) => {
    await tx.shipment.update({
      where: { id },
      data: {
        carrier: input.carrier,
        trackingNumber: input.trackingNumber,
        assignedToId: input.assignedToId,
        expectedDeliveryAt: input.expectedDeliveryAt,
        notes: input.notes,
      },
    });
    if (reassigned) await tx.shipmentEvent.create({ data: { shipmentId: id, type: "assigned", note, userId: actor.id } });
    return getShipmentDetail(id, tx);
  });
}

/** Pending or packed only; the picked items are released. */
export async function deleteShipment(actor: CrmActor, id: number) {
  const existing = await findWorkable(actor, id);
  if (existing.status !== "pending" && existing.status !== "packed") {
    throw ApiError.unprocessable(`Only pending or packed shipments can be deleted (this one is ${existing.status})`);
  }
  const sold = await prisma.stockMovement.count({ where: { shipmentId: id } });
  if (sold) {
    throw ApiError.unprocessable("This shipment already sold its items when it was shipped, so it can't be deleted. Move it forward instead.");
  }
  const deleted = await prisma.shipment.deleteMany({ where: { id, status: { in: ["pending", "packed"] } } });
  if (deleted.count !== 1) throw ApiError.conflict("The shipment changed while it was being deleted. Reload and try again.");
}
