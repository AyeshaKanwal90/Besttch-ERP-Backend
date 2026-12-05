import { PrismaClient } from "@prisma/client";
import { prisma as appPrisma } from "../src/config/prisma";
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_NAMES } from "../src/constants/permissions";
import { addDays, todayDate } from "../src/utils/dates";
import { confirmOrder, createOrder } from "../src/services/orders.service";
import { createShipment } from "../src/services/shipments.service";
import { addNote, moveShipment, setDelay } from "../src/services/shipmentStatus.service";
import { CrmActor } from "../src/services/crmAccess";

/**
 * Logistics demo data, built with the real services so numbering, item
 * picking, stock movements and timelines are genuine: 8 shipments across
 * every status and three carriers, two of them delayed (one delivered
 * late), some assigned to Diego, others to Priya or Liam or nobody. Uses
 * the ERP demo orders plus five small new ones. Only docks, mice and one
 * laptop are sold, so no product drops to its reorder level. Event dates
 * are then moved into the past. Only runs while shipments are empty.
 */
export async function seedLogisticsDemo(prisma: PrismaClient) {
  if (await prisma.shipment.count()) {
    console.log("Shipments already exist; skipping the logistics demo set.");
    return;
  }

  const userId = async (email: string) => (await prisma.user.findUnique({ where: { email }, select: { id: true } }))?.id;
  const companyId = async (name: string) => (await prisma.company.findFirst({ where: { name, deletedAt: null }, select: { id: true } }))?.id;
  const productId = async (sku: string) => (await prisma.product.findUnique({ where: { sku }, select: { id: true } }))?.id;
  const orders = await prisma.order.findMany({ where: { status: { in: ["confirmed", "fulfilled"] } }, select: { id: true, status: true }, orderBy: { id: "asc" } });
  const fulfilled = orders.filter((o) => o.status === "fulfilled");
  const confirmed = orders.filter((o) => o.status === "confirmed");

  const ids = {
    admin: await userId("admin@besttech.com"),
    northwind: await companyId("Northwind Traders"),
    globex: await companyId("Globex Logistics"),
    initech: await companyId("Initech Solutions"),
    mouse: await productId("ACC-MXM3S"),
    dock: await productId("ACC-DOCK"),
    o1: fulfilled[0]?.id,
    o2: fulfilled[1]?.id,
    o3: confirmed[0]?.id,
  };
  const missing = Object.entries(ids).filter(([, id]) => !id).map(([key]) => key);
  if (missing.length) {
    console.log(`ERP demo records are missing (${missing.join(", ")}); skipping the logistics demo set.`);
    return;
  }
  const id = ids as Record<keyof typeof ids, number>;

  console.log("Seeding logistics demo data...");
  // Demo staff (SEED_DEMO_USERS); without them the shipments stay unassigned.
  const staff = {
    diego: await userId("diego.fernandez@besttech.com"),
    priya: await userId("priya.sharma@besttech.com"),
    liam: await userId("liam.o.connor@besttech.com"),
  };
  if (!staff.diego || !staff.priya || !staff.liam) {
    console.log("  Demo staff users are missing; the demo shipments are left unassigned.");
  }

  const admin: CrmActor = { id: id.admin, permissions: new Set(PERMISSION_NAMES) };
  const diego: CrmActor | null = staff.diego ? { id: staff.diego, permissions: new Set(DEFAULT_ROLE_PERMISSIONS.staff) } : null;
  const today = todayDate();
  const day = (offset: number) => addDays(today, offset);
  // A moment in server time, `offset` days from today (never in the future).
  const at = (offset: number, hour = 10) => {
    const now = new Date();
    const date = new Date(now);
    date.setDate(date.getDate() + offset);
    date.setHours(hour, 0, 0, 0);
    return date > now ? now : date;
  };

  /** Runs one service call and dates the events it wrote. */
  async function on(shipmentId: number, when: Date, action: () => Promise<unknown>) {
    const started = new Date();
    await action();
    await prisma.shipmentEvent.updateMany({ where: { shipmentId, at: { gte: started } }, data: { at: when } });
  }

  async function newOrder(company: number, product: number, notes: string, created: number) {
    const order = await createOrder({ companyId: company, notes, lines: [{ productId: product, quantity: 1 }] }, id.admin);
    await confirmOrder(order.id);
    await prisma.order.update({ where: { id: order.id }, data: { createdAt: at(created - 1, 9), confirmedAt: at(created - 1, 11) } });
    return order.id;
  }

  async function ship(
    orderId: number,
    plan: {
      created: number;
      carrier?: string;
      tracking?: string;
      assignedToId?: number;
      expected?: number;
      packed?: number;
      shipped?: number;
      delivered?: number;
      delay?: { on: number; reason: string };
      note?: { on: number; text: string };
    }
  ) {
    const started = new Date();
    const shipment = await createShipment(
      {
        orderId,
        carrier: plan.carrier ?? null,
        trackingNumber: plan.tracking ?? null,
        assignedToId: plan.assignedToId ?? null,
        expectedDeliveryAt: plan.expected !== undefined ? day(plan.expected) : null,
      },
      id.admin
    );
    await prisma.shipmentEvent.updateMany({ where: { shipmentId: shipment.id, at: { gte: started } }, data: { at: at(plan.created, 9) } });
    const actor = diego && plan.assignedToId === diego.id ? diego : admin;
    const move = (status: "packed" | "shipped" | "delivered") => () => moveShipment(actor, shipment.id, { status });
    if (plan.packed !== undefined) await on(shipment.id, at(plan.packed, 14), move("packed"));
    if (plan.shipped !== undefined) await on(shipment.id, at(plan.shipped, 16), move("shipped"));
    if (plan.delay) {
      const { reason } = plan.delay;
      await on(shipment.id, at(plan.delay.on, 12), () => setDelay(actor, shipment.id, { isDelayed: true, reason }));
    }
    if (plan.delivered !== undefined) await on(shipment.id, at(plan.delivered, 11), move("delivered"));
    if (plan.note) await on(shipment.id, at(plan.note.on, 13), () => addNote(actor, shipment.id, plan.note!.text));

    const shippedAt = plan.shipped !== undefined ? at(plan.shipped, 16) : null;
    await prisma.shipment.update({
      where: { id: shipment.id },
      data: {
        createdAt: at(plan.created, 9),
        shippedAt,
        deliveredAt: plan.delivered !== undefined ? at(plan.delivered, 11) : null,
      },
    });
    if (shippedAt) {
      await prisma.stockMovement.updateMany({ where: { shipmentId: shipment.id }, data: { createdAt: shippedAt } });
      if (shipment.stockOnShip) await prisma.order.update({ where: { id: orderId }, data: { fulfilledAt: shippedAt } });
    }
  }

  // From the ERP demo orders --------------------------------------------
  await ship(id.o1, { created: -121, carrier: "UPS", tracking: "1Z84A2E10356781234", assignedToId: staff.diego, expected: -116, packed: -121, shipped: -120, delivered: -117 });
  await ship(id.o2, {
    created: -41, carrier: "FedEx", tracking: "773994021185", assignedToId: staff.priya, expected: -37,
    packed: -41, shipped: -40, delay: { on: -37, reason: "Held at the regional hub after a storm" }, delivered: -34,
  });
  await ship(id.o3, {
    created: -6, carrier: "DHL", tracking: "JD014600006281734512", assignedToId: staff.diego, expected: 1,
    packed: -5, shipped: -4, note: { on: -3, text: "Hannah asked for a call 30 minutes before delivery." },
  });

  // Small new orders ------------------------------------------------------
  const o6 = await newOrder(id.initech, id.dock, "Spare docking station", -10);
  await ship(o6, {
    created: -10, carrier: "UPS", tracking: "1Z84A2E10356789876", assignedToId: staff.liam, expected: -3,
    packed: -9, shipped: -8, delay: { on: -3, reason: "Customs inspection at the border" },
  });
  const o10 = await newOrder(id.northwind, id.dock, "Docking station for reception", -16);
  await ship(o10, { created: -16, carrier: "DHL", tracking: "JD014600006281730001", assignedToId: staff.liam, expected: -11, packed: -15, shipped: -14, delivered: -11 });
  const o7 = await newOrder(id.northwind, id.mouse, "Replacement mouse", -2);
  await ship(o7, { created: -2, carrier: "FedEx", assignedToId: staff.diego, expected: 4, packed: -1 });
  const o8 = await newOrder(id.globex, id.dock, "Dock for the Shelbyville depot", -1);
  await ship(o8, { created: -1 });
  const o9 = await newOrder(id.initech, id.mouse, "Mouse for the office manager", 0);
  await ship(o9, { created: 0, carrier: "DHL", assignedToId: staff.diego, expected: 6 });

  await appPrisma.$disconnect();
  console.log("  8 shipments (2 pending, 1 packed, 2 shipped, 3 delivered; 2 delayed), 5 extra orders");
}
