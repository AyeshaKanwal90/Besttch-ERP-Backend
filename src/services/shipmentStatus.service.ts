import { Prisma, ShipmentStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { can, CrmActor } from "./crmAccess";
import { lockStock } from "./orders.service";
import { MovementInput, recordMovements } from "./stockMovements.service";
import { eventSelect, formatEvent, SHIPMENT_FLOW } from "./shipmentFormat";
import { findWorkable, getShipmentDetail } from "./shipments.service";

type Tx = Prisma.TransactionClient;

/**
 * Status moves, delay flags and notes. Every change claims the shipment
 * with a conditional update (`where status = from`), so of two concurrent
 * moves only one wins, and writes a ShipmentEvent.
 */

export interface MoveInput {
  status: ShipmentStatus;
  note?: string | null;
  carrier?: string | null;
  trackingNumber?: string | null;
}

export interface DelayInput {
  isDelayed: boolean;
  reason?: string | null;
  expectedDeliveryAt?: Date | null;
}

function invalid(field: string, message: string): never {
  throw ApiError.unprocessable("Validation failed", { [field]: [message] });
}

/**
 * Sells the shipment's items for its (still confirmed) order: each item
 * must still be in stock; it is sold at its order line's unit price with
 * an out/sale movement carrying orderId and shipmentId, the item ids go
 * on the lines and the order becomes fulfilled. If the order is already
 * fulfilled (the shipment went shipped -> packed -> shipped, or was made
 * from a fulfilled order) nothing is sold again.
 */
async function sellItems(tx: Tx, shipment: { id: number; orderId: number; shipmentNumber: string }, userId: number) {
  const claimed = await tx.order.updateMany({
    where: { id: shipment.orderId, status: "confirmed" },
    data: { status: "fulfilled", fulfilledAt: new Date() },
  });
  if (claimed.count !== 1) {
    const order = await tx.order.findUniqueOrThrow({ where: { id: shipment.orderId }, select: { status: true } });
    if (order.status === "fulfilled") return;
    throw ApiError.unprocessable(`The order is ${order.status}, so this shipment can't be shipped`);
  }

  const items = await tx.shipmentItem.findMany({
    where: { shipmentId: shipment.id },
    select: { itemId: true, productId: true, item: { select: { status: true, warehouseId: true, itemCode: true, serialNumber: true } } },
    orderBy: { id: "asc" },
  });
  const gone = items.filter((row) => row.item.status !== "in_stock");
  if (gone.length) {
    const names = gone.map((row) => row.item.serialNumber ?? row.item.itemCode);
    throw ApiError.unprocessable(`Item ${names.join(", ")} is no longer in stock`, {
      items: names.map((name) => `${name} is no longer in stock`),
    });
  }

  const lines = await tx.orderLine.findMany({
    where: { orderId: shipment.orderId },
    select: { id: true, productId: true, quantity: true, unitPrice: true },
    orderBy: { id: "asc" },
  });
  const pool = [...items];
  const movements: MovementInput[] = [];
  for (const [index, line] of lines.entries()) {
    const mine = pool.filter((row) => row.productId === line.productId).slice(0, line.quantity);
    if (mine.length < line.quantity) {
      throw ApiError.unprocessable("The shipment doesn't hold enough items for the order", {
        [`lines.${index}`]: [`Only ${mine.length} of ${line.quantity} on the shipment`],
      });
    }
    mine.forEach((row) => pool.splice(pool.indexOf(row), 1));
    const ids = mine.map((row) => row.itemId);

    const sold = await tx.item.updateMany({
      where: { id: { in: ids }, status: "in_stock" },
      data: { status: "sold", price: line.unitPrice },
    });
    if (sold.count !== ids.length) throw ApiError.conflict("Stock changed while the shipment was being shipped. Try again.");
    await tx.orderLine.update({ where: { id: line.id }, data: { itemIds: ids } });

    for (const row of mine) {
      movements.push({
        productId: row.productId,
        warehouseId: row.item.warehouseId,
        itemId: row.itemId,
        type: "out",
        reason: "sale",
        quantity: 1,
        userId,
        reference: shipment.shipmentNumber,
        orderId: shipment.orderId,
        shipmentId: shipment.id,
      });
    }
  }
  await recordMovements(tx, movements);
}

/**
 * One step forward (pending -> packed -> shipped -> delivered), or one
 * step back with shipments.manage and a note. Shipping needs a carrier.
 */
export async function moveShipment(actor: CrmActor, id: number, input: MoveInput) {
  const shipment = await findWorkable(actor, id);
  const from = shipment.status;
  const to = input.status;
  const step = SHIPMENT_FLOW.indexOf(to) - SHIPMENT_FLOW.indexOf(from);

  if (step === 0) throw ApiError.unprocessable(`This shipment is already ${to}`);
  if (step > 1) throw ApiError.unprocessable(`Shipments move one step at a time: ${from} can only move to ${SHIPMENT_FLOW[SHIPMENT_FLOW.indexOf(from) + 1]}`);
  if (step < -1) throw ApiError.unprocessable(`Shipments move back one step at a time: ${from} can only move back to ${SHIPMENT_FLOW[SHIPMENT_FLOW.indexOf(from) - 1]}`);
  if (step < 0) {
    if (!can(actor, "shipments.manage")) throw ApiError.forbidden("Only users who can manage shipments can move them back");
    if (!input.note) invalid("note", "Say why the shipment is moving back");
  }

  const carrier = input.carrier ?? shipment.carrier;
  if (to === "shipped" && step > 0 && !carrier) invalid("carrier", "Enter the carrier before marking the shipment shipped");

  const now = new Date();
  const data: Prisma.ShipmentUpdateManyMutationInput = {
    status: to,
    ...(input.carrier !== undefined ? { carrier: input.carrier } : {}),
    ...(input.trackingNumber !== undefined ? { trackingNumber: input.trackingNumber } : {}),
  };
  if (to === "shipped" && step > 0) data.shippedAt = now;
  if (to === "delivered") data.deliveredAt = now;
  if (from === "delivered") data.deliveredAt = null;
  if (from === "shipped" && to === "packed") data.shippedAt = null;

  let note = input.note ?? null;
  if (from === "shipped" && to === "packed") note = `${note} (stock was not restored)`;

  return prisma.$transaction(
    async (tx) => {
      const selling = to === "shipped" && step > 0 && shipment.stockOnShip;
      if (selling) await lockStock(tx);

      const claimed = await tx.shipment.updateMany({ where: { id, status: from }, data });
      if (claimed.count !== 1) throw ApiError.conflict("This shipment was moved by someone else. Reload and try again.");

      if (selling) await sellItems(tx, shipment, actor.id);
      await tx.shipmentEvent.create({
        data: { shipmentId: id, type: "status_change", fromStatus: from, toStatus: to, note, userId: actor.id },
      });
      return getShipmentDetail(id, tx);
    },
    { timeout: 30000 }
  );
}

/** Flag (with a reason) or clear a delay. Delivered shipments can't change. */
export async function setDelay(actor: CrmActor, id: number, input: DelayInput) {
  const shipment = await findWorkable(actor, id);
  if (shipment.status === "delivered") throw ApiError.unprocessable("Delivered shipments can't be flagged or cleared");
  if (input.isDelayed && !input.reason) invalid("reason", "Say why the shipment is delayed");
  if (!input.isDelayed && !shipment.isDelayed) throw ApiError.unprocessable("This shipment isn't flagged as delayed");

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.shipment.updateMany({
      where: { id, status: { not: "delivered" } },
      data: {
        isDelayed: input.isDelayed,
        delayReason: input.isDelayed ? input.reason : null,
        ...(input.expectedDeliveryAt !== undefined ? { expectedDeliveryAt: input.expectedDeliveryAt } : {}),
      },
    });
    if (claimed.count !== 1) throw ApiError.unprocessable("Delivered shipments can't be flagged or cleared");

    await tx.shipmentEvent.create({
      data: {
        shipmentId: id,
        type: input.isDelayed ? "delay_flagged" : "delay_cleared",
        note: input.reason ?? null,
        userId: actor.id,
      },
    });
    return getShipmentDetail(id, tx);
  });
}

export async function addNote(actor: CrmActor, id: number, note: string) {
  await findWorkable(actor, id);
  const row = await prisma.shipmentEvent.create({
    data: { shipmentId: id, type: "note", note, userId: actor.id },
    select: eventSelect,
  });
  return formatEvent(row);
}
