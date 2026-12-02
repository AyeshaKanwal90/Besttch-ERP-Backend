import { OrderStatus, Prisma, ShipmentStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { money } from "../utils/money";
import { pageMeta } from "./crmAccess";
import { effectiveStatus } from "./erpFormat";
import { formatClientShipment, ShipmentRow, shipmentSelect } from "./shipmentFormat";

/**
 * Orders and shipments in the client portal. Every function takes the
 * caller's companyId first and only matches that company's records.
 * Draft orders don't exist for clients; anything outside the scope
 * answers 404.
 */

export type PortalOrderStatus = Exclude<OrderStatus, "draft">;

interface Page {
  page: number;
  perPage: number;
}

export function portalOrderScope(companyId: number): Prisma.OrderWhereInput {
  return { companyId, status: { not: "draft" } };
}

export function portalShipmentScope(companyId: number): Prisma.ShipmentWhereInput {
  return { companyId };
}

const portalOrderSelect = {
  id: true,
  orderNumber: true,
  status: true,
  subtotal: true,
  createdAt: true,
  confirmedAt: true,
  fulfilledAt: true,
  cancelledAt: true,
  _count: { select: { lines: true } },
  // Only an issued invoice (not a draft, not cancelled) is shown.
  invoices: {
    where: { status: { notIn: ["draft", "cancelled"] } },
    select: { id: true, number: true, status: true, dueDate: true },
    orderBy: { id: "desc" },
    take: 1,
  },
  shipments: {
    select: { id: true, shipmentNumber: true, status: true },
    orderBy: { id: "desc" },
    take: 1,
  },
} satisfies Prisma.OrderSelect;

const portalOrderDetailSelect = {
  ...portalOrderSelect,
  lines: {
    select: { quantity: true, unitPrice: true, lineTotal: true, product: { select: { name: true, sku: true } } },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.OrderSelect;

type PortalOrderRow = Prisma.OrderGetPayload<{ select: typeof portalOrderSelect }>;
type PortalOrderDetailRow = Prisma.OrderGetPayload<{ select: typeof portalOrderDetailSelect }>;

export function formatPortalOrder(row: PortalOrderRow) {
  const invoice = row.invoices[0];
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    status: row.status,
    subtotal: money(row.subtotal),
    lineCount: row._count.lines,
    createdAt: row.createdAt,
    confirmedAt: row.confirmedAt,
    fulfilledAt: row.fulfilledAt,
    cancelledAt: row.cancelledAt,
    invoice: invoice ? { id: invoice.id, number: invoice.number, status: effectiveStatus(invoice) } : null,
    shipment: row.shipments[0] ?? null,
  };
}

function formatPortalOrderDetail(row: PortalOrderDetailRow) {
  return {
    ...formatPortalOrder(row),
    lines: row.lines.map((line) => ({
      product: line.product,
      quantity: line.quantity,
      unitPrice: money(line.unitPrice),
      lineTotal: money(line.lineTotal),
    })),
  };
}

/** Newest first. */
export async function listPortalOrders(companyId: number, params: Page & { status?: PortalOrderStatus }) {
  const where: Prisma.OrderWhereInput = { AND: [portalOrderScope(companyId), params.status ? { status: params.status } : {}] };
  const [total, rows] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      select: portalOrderSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);
  return { orders: rows.map(formatPortalOrder), meta: pageMeta(params.page, params.perPage, total) };
}

export async function getPortalOrder(companyId: number, id: number) {
  const row = await prisma.order.findFirst({ where: { AND: [portalOrderScope(companyId), { id }] }, select: portalOrderDetailSelect });
  if (!row) throw ApiError.notFound("Order not found");
  return formatPortalOrderDetail(row);
}

export async function recentPortalOrders(companyId: number, take = 5) {
  const rows = await prisma.order.findMany({
    where: portalOrderScope(companyId),
    select: portalOrderSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
  });
  return rows.map(formatPortalOrder);
}

// ---------------------------------------------------------------- shipments

/** The logistics ClientShipment shape, with the order's id so the portal can link to it. */
export function formatPortalShipment(row: ShipmentRow) {
  return { ...formatClientShipment(row), order: { id: row.order.id, orderNumber: row.order.orderNumber } };
}

/** Newest first, in the logistics ClientShipment shape. */
export async function listPortalShipments(companyId: number, params: Page & { status?: ShipmentStatus }) {
  const where: Prisma.ShipmentWhereInput = { AND: [portalShipmentScope(companyId), params.status ? { status: params.status } : {}] };
  const [total, rows] = await Promise.all([
    prisma.shipment.count({ where }),
    prisma.shipment.findMany({
      where,
      select: shipmentSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);
  return { shipments: rows.map(formatPortalShipment), meta: pageMeta(params.page, params.perPage, total) };
}

async function findPortalShipment(companyId: number, id: number) {
  const row = await prisma.shipment.findFirst({ where: { AND: [portalShipmentScope(companyId), { id }] }, select: shipmentSelect });
  if (!row) throw ApiError.notFound("Shipment not found");
  return row;
}

export async function getPortalShipment(companyId: number, id: number) {
  return formatPortalShipment(await findPortalShipment(companyId, id));
}

/** Status and delay events only, oldest first, without notes or users. */
export async function getPortalShipmentTimeline(companyId: number, id: number) {
  const shipment = await findPortalShipment(companyId, id);
  const events = await prisma.shipmentEvent.findMany({
    where: { shipmentId: shipment.id, type: { in: ["status_change", "delay_flagged", "delay_cleared"] } },
    select: { type: true, fromStatus: true, toStatus: true, at: true },
    orderBy: [{ at: "asc" }, { id: "asc" }],
  });
  return events.map((event) => ({ type: event.type, fromStatus: event.fromStatus, toStatus: event.toStatus, at: event.at, note: null }));
}

/** Shipments that haven't been delivered yet, newest first. */
export async function activePortalShipments(companyId: number) {
  const rows = await prisma.shipment.findMany({
    where: { AND: [portalShipmentScope(companyId), { status: { not: "delivered" } }] },
    select: shipmentSelect,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return rows.map(formatPortalShipment);
}
