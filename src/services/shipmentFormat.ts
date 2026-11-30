import { Prisma, ShipmentStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { todayDate } from "../utils/dates";
import { can, CrmActor } from "./crmAccess";
import { userRefSelect } from "./crmFormat";
import { companyRefSelect, productRefSelect } from "./erpFormat";

/**
 * Who sees which shipments, and the response shapes.
 *
 *   shipments.view           every shipment
 *   shipments.view.assigned  assignedToId = me
 *   shipments.view.own       the company of the CRM contact linked to me
 *                            (contact.userId), in the slimmer ClientShipment shape
 *
 * Changes (status, delay, notes, edits) are limited to the "work scope":
 * every shipment with shipments.view, otherwise only those assigned to me.
 * Out-of-scope records answer 404.
 */

export const SHIPMENT_FLOW: ShipmentStatus[] = ["pending", "packed", "shipped", "delivered"];

export type ViewMode = "all" | "assigned" | "own" | null;

// Matches nothing.
const NOTHING = { id: -1 } as const;

export function viewMode(actor: CrmActor): ViewMode {
  if (can(actor, "shipments.view")) return "all";
  if (can(actor, "shipments.view.assigned")) return "assigned";
  if (can(actor, "shipments.view.own")) return "own";
  return null;
}

/** The company a client user belongs to, through their linked CRM contact. */
export async function ownCompanyId(userId: number): Promise<number | null> {
  const contact = await prisma.contact.findFirst({
    where: { userId, deletedAt: null },
    select: { companyId: true },
  });
  return contact?.companyId ?? null;
}

export async function viewScope(actor: CrmActor, mode = viewMode(actor)): Promise<Prisma.ShipmentWhereInput> {
  if (mode === "all") return {};
  if (mode === "assigned") return { assignedToId: actor.id };
  if (mode === "own") {
    const companyId = await ownCompanyId(actor.id);
    return companyId ? { companyId } : NOTHING;
  }
  return NOTHING;
}

/** Shipments the user may change (and see on the board). */
export function workScope(actor: CrmActor): Prisma.ShipmentWhereInput {
  return can(actor, "shipments.view") ? {} : { assignedToId: actor.id };
}

// ---------------------------------------------------------------- shapes

export const shipmentSelect = {
  id: true,
  shipmentNumber: true,
  status: true,
  orderId: true,
  companyId: true,
  carrier: true,
  trackingNumber: true,
  assignedToId: true,
  isDelayed: true,
  delayReason: true,
  expectedDeliveryAt: true,
  shippedAt: true,
  deliveredAt: true,
  notes: true,
  stockOnShip: true,
  createdAt: true,
  updatedAt: true,
  order: { select: { id: true, orderNumber: true, status: true } },
  company: companyRefSelect,
  assignedTo: { select: userRefSelect },
  createdBy: { select: userRefSelect },
  _count: { select: { items: true } },
} satisfies Prisma.ShipmentSelect;

export const shipmentDetailSelect = {
  ...shipmentSelect,
  warehouse: { select: { id: true, name: true } },
  items: {
    select: {
      id: true,
      item: { select: { id: true, itemCode: true, serialNumber: true, status: true } },
      product: productRefSelect,
    },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.ShipmentSelect;

export const eventSelect = {
  id: true,
  type: true,
  fromStatus: true,
  toStatus: true,
  note: true,
  at: true,
  user: { select: userRefSelect },
} satisfies Prisma.ShipmentEventSelect;

export type ShipmentRow = Prisma.ShipmentGetPayload<{ select: typeof shipmentSelect }>;
export type ShipmentDetailRow = Prisma.ShipmentGetPayload<{ select: typeof shipmentDetailSelect }>;
export type EventRow = Prisma.ShipmentEventGetPayload<{ select: typeof eventSelect }>;

/** Not delivered and expected before today. */
export function isOverdue(row: { status: ShipmentStatus; expectedDeliveryAt: Date | null }, today = todayDate()) {
  return row.status !== "delivered" && !!row.expectedDeliveryAt && row.expectedDeliveryAt < today;
}

export function formatShipment(row: ShipmentRow, today = todayDate()) {
  return {
    id: row.id,
    shipmentNumber: row.shipmentNumber,
    status: row.status,
    order: row.order,
    company: row.company,
    carrier: row.carrier,
    trackingNumber: row.trackingNumber,
    assignedTo: row.assignedTo,
    isDelayed: row.isDelayed,
    delayReason: row.delayReason,
    expectedDeliveryAt: row.expectedDeliveryAt,
    shippedAt: row.shippedAt,
    deliveredAt: row.deliveredAt,
    notes: row.notes,
    itemCount: row._count.items,
    overdue: isOverdue(row, today),
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function formatShipmentDetail(row: ShipmentDetailRow, today = todayDate()) {
  return {
    ...formatShipment(row, today),
    items: row.items,
    warehouse: row.warehouse,
    stockOnShip: row.stockOnShip,
  };
}

/** What shipments.view.own users get: status and tracking only. */
export function formatClientShipment(row: ShipmentRow) {
  return {
    id: row.id,
    shipmentNumber: row.shipmentNumber,
    status: row.status,
    carrier: row.carrier,
    trackingNumber: row.trackingNumber,
    expectedDeliveryAt: row.expectedDeliveryAt,
    shippedAt: row.shippedAt,
    deliveredAt: row.deliveredAt,
    isDelayed: row.isDelayed,
    order: { orderNumber: row.order.orderNumber },
  };
}

export function formatEvent(row: EventRow) {
  return {
    id: row.id,
    type: row.type,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    note: row.note,
    user: row.user,
    at: row.at,
  };
}
