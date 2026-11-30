import request from "supertest";
import { Prisma } from "@prisma/client";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";
import { eventRow, shipmentRow } from "./helpers/logistics";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });
const move = (user: typeof FAKE_ADMIN, body: object, id = 1) => request(app).patch(`/api/shipments/${id}/status`).set(as(user)).send(body);

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.shipment.findUnique.mockResolvedValue(shipmentRow());
  db.shipment.updateMany.mockResolvedValue({ count: 1 });
});

describe("PATCH /api/shipments/:id/status", () => {
  it("moves an assigned shipment forward one step with a conditional claim and an event", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "pending" }));

    const res = await move(FAKE_STAFF, { status: "packed", note: "Boxed" });

    expect(res.status).toBe(200);
    expect(db.shipment.findFirst.mock.calls[0][0].where.AND[0]).toEqual({ assignedToId: FAKE_STAFF.id });
    expect(db.shipment.updateMany.mock.calls[0][0]).toEqual({ where: { id: 1, status: "pending" }, data: { status: "packed" } });
    expect(db.shipmentEvent.create.mock.calls[0][0].data).toEqual({
      shipmentId: 1,
      type: "status_change",
      fromStatus: "pending",
      toStatus: "packed",
      note: "Boxed",
      userId: FAKE_STAFF.id,
    });
  });

  it("refuses skipped steps, no-op moves and unknown statuses", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "pending" }));

    const skip = await move(FAKE_ADMIN, { status: "shipped" });
    const same = await move(FAKE_ADMIN, { status: "pending" });
    const bad = await move(FAKE_ADMIN, { status: "lost" });

    expect(skip.status).toBe(422);
    expect(skip.body.message).toMatch(/one step at a time/);
    expect(same.status).toBe(422);
    expect(bad.status).toBe(422);
    expect(db.shipment.updateMany).not.toHaveBeenCalled();
  });

  it("needs shipments.manage and a note to move back", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "shipped", shippedAt: new Date() }));

    const staff = await move(FAKE_STAFF, { status: "packed", note: "Returned to depot" });
    const noNote = await move(FAKE_ADMIN, { status: "packed" });
    const twoBack = await move(FAKE_ADMIN, { status: "pending", note: "x" });
    const ok = await move(FAKE_ADMIN, { status: "packed", note: "Returned to depot" });

    expect(staff.status).toBe(403);
    expect(noNote.status).toBe(422);
    expect(noNote.body.errors.note).toBeDefined();
    expect(twoBack.status).toBe(422);
    expect(ok.status).toBe(200);
    expect(db.shipment.updateMany.mock.calls[0][0]).toEqual({ where: { id: 1, status: "shipped" }, data: { status: "packed", shippedAt: null } });
    expect(db.shipmentEvent.create.mock.calls[0][0].data.note).toBe("Returned to depot (stock was not restored)");
    expect(db.item.updateMany).not.toHaveBeenCalled();
  });

  it("clears deliveredAt when moving delivered back to shipped, without selling again", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "delivered" }));

    const res = await move(FAKE_ADMIN, { status: "shipped", note: "Wrong address" });

    expect(res.status).toBe(200);
    expect(db.shipment.updateMany.mock.calls[0][0].data).toEqual({ status: "shipped", deliveredAt: null });
    expect(db.order.updateMany).not.toHaveBeenCalled();
  });

  it("sets deliveredAt on delivery", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "shipped" }));
    await move(FAKE_STAFF, { status: "delivered" });
    expect(db.shipment.updateMany.mock.calls[0][0].data.deliveredAt).toBeInstanceOf(Date);
  });

  it("needs a carrier to ship", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "packed", carrier: null, stockOnShip: false }));

    const missing = await move(FAKE_ADMIN, { status: "shipped" });
    const given = await move(FAKE_ADMIN, { status: "shipped", carrier: "FedEx", trackingNumber: "FX1" });

    expect(missing.status).toBe(422);
    expect(missing.body.errors.carrier).toBeDefined();
    expect(given.status).toBe(200);
    expect(db.shipment.updateMany.mock.calls[0][0].data).toMatchObject({ status: "shipped", carrier: "FedEx", trackingNumber: "FX1" });
    expect(db.shipment.updateMany.mock.calls[0][0].data.shippedAt).toBeInstanceOf(Date);
    // Made from a fulfilled order: no stock change.
    expect(db.order.updateMany).not.toHaveBeenCalled();
    expect(db.stockMovement.createMany).not.toHaveBeenCalled();
  });

  it("sells the items and fulfils the order when a stockOnShip shipment ships", async () => {
    const unitPrice = new Prisma.Decimal("1149.00");
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "packed" }));
    db.order.updateMany.mockResolvedValue({ count: 1 });
    db.shipmentItem.findMany.mockResolvedValue([
      { itemId: 31, productId: 5, item: { status: "in_stock", warehouseId: 1, itemCode: "BT-31", serialNumber: "SN-31" } },
      { itemId: 32, productId: 5, item: { status: "in_stock", warehouseId: 2, itemCode: "BT-32", serialNumber: null } },
    ]);
    db.orderLine.findMany.mockResolvedValue([{ id: 11, productId: 5, quantity: 2, unitPrice }]);
    db.item.updateMany.mockResolvedValue({ count: 2 });

    const res = await move(FAKE_STAFF, { status: "shipped" });

    expect(res.status).toBe(200);
    expect(db.$executeRaw).toHaveBeenCalled();
    expect(db.order.updateMany.mock.calls[0][0].where).toEqual({ id: 1, status: "confirmed" });
    expect(db.item.updateMany.mock.calls[0][0]).toEqual({ where: { id: { in: [31, 32] }, status: "in_stock" }, data: { status: "sold", price: unitPrice } });
    expect(db.orderLine.update).toHaveBeenCalledWith({ where: { id: 11 }, data: { itemIds: [31, 32] } });
    const movements = db.stockMovement.createMany.mock.calls[0][0].data;
    expect(movements[1]).toMatchObject({ itemId: 32, warehouseId: 2, type: "out", reason: "sale", orderId: 1, shipmentId: 1, reference: "SHP-2026-0001" });
  });

  it("does not sell twice when the order is already fulfilled (shipped -> packed -> shipped)", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "packed" }));
    db.order.updateMany.mockResolvedValue({ count: 0 });
    db.order.findUniqueOrThrow.mockResolvedValue({ status: "fulfilled" });

    const res = await move(FAKE_ADMIN, { status: "shipped" });

    expect(res.status).toBe(200);
    expect(db.item.updateMany).not.toHaveBeenCalled();
    expect(db.stockMovement.createMany).not.toHaveBeenCalled();
  });

  it("refuses to ship when a picked item has left stock, naming it", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "packed" }));
    db.order.updateMany.mockResolvedValue({ count: 1 });
    db.shipmentItem.findMany.mockResolvedValue([
      { itemId: 31, productId: 5, item: { status: "damaged", warehouseId: 1, itemCode: "BT-31", serialNumber: "SN-31" } },
    ]);

    const res = await move(FAKE_ADMIN, { status: "shipped" });

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Item SN-31 is no longer in stock");
    expect(db.shipmentEvent.create).not.toHaveBeenCalled();
  });

  it("answers 409 when another request moved it first", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "pending" }));
    db.shipment.updateMany.mockResolvedValue({ count: 0 });

    const res = await move(FAKE_ADMIN, { status: "packed" });

    expect(res.status).toBe(409);
  });

  it("answers 404 outside staff scope and 403 to clients", async () => {
    db.shipment.findFirst.mockResolvedValue(null);
    const staff = await move(FAKE_STAFF, { status: "packed" });
    const client = await move(FAKE_CLIENT, { status: "packed" });
    expect([staff.status, client.status]).toEqual([404, 403]);
  });
});

describe("POST /api/shipments/:id/delay", () => {
  const delay = (user: typeof FAKE_ADMIN, body: object) => request(app).post("/api/shipments/1/delay").set(as(user)).send(body);

  it("flags with a reason and a new expected date", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "shipped" }));

    const noReason = await delay(FAKE_STAFF, { isDelayed: true });
    const ok = await delay(FAKE_STAFF, { isDelayed: true, reason: "Weather", expectedDeliveryAt: "2026-12-12" });

    expect(noReason.status).toBe(422);
    expect(noReason.body.errors.reason).toBeDefined();
    expect(ok.status).toBe(200);
    const args = db.shipment.updateMany.mock.calls[0][0];
    expect(args.where).toEqual({ id: 1, status: { not: "delivered" } });
    expect(args.data).toMatchObject({ isDelayed: true, delayReason: "Weather" });
    expect(args.data.expectedDeliveryAt.toISOString()).toBe("2026-12-12T00:00:00.000Z");
    expect(db.shipmentEvent.create.mock.calls[0][0].data).toMatchObject({ type: "delay_flagged", note: "Weather" });
  });

  it("clears a delay, and refuses clearing one that isn't set", async () => {
    db.shipment.findFirst.mockResolvedValueOnce(shipmentRow({ isDelayed: true })).mockResolvedValueOnce(shipmentRow({ isDelayed: false }));

    const cleared = await delay(FAKE_ADMIN, { isDelayed: false });
    const notSet = await delay(FAKE_ADMIN, { isDelayed: false });

    expect(cleared.status).toBe(200);
    expect(db.shipment.updateMany.mock.calls[0][0].data).toEqual({ isDelayed: false, delayReason: null });
    expect(db.shipmentEvent.create.mock.calls[0][0].data.type).toBe("delay_cleared");
    expect(notSet.status).toBe(422);
  });

  it("refuses delivered shipments, out-of-scope staff and clients", async () => {
    db.shipment.findFirst.mockResolvedValueOnce(shipmentRow({ status: "delivered" })).mockResolvedValueOnce(null);

    const delivered = await delay(FAKE_ADMIN, { isDelayed: true, reason: "Late" });
    const staff = await delay(FAKE_STAFF, { isDelayed: true, reason: "Late" });
    const client = await delay(FAKE_CLIENT, { isDelayed: true, reason: "Late" });

    expect([delivered.status, staff.status, client.status]).toEqual([422, 404, 403]);
  });
});

describe("POST /api/shipments/:id/notes", () => {
  it("adds a note event", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow());
    db.shipmentEvent.create.mockResolvedValue(eventRow({ id: 9, type: "note", toStatus: null, note: "Leave at reception" }));

    const res = await request(app).post("/api/shipments/1/notes").set(as(FAKE_STAFF)).send({ note: " Leave at reception " });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ id: 9, type: "note", note: "Leave at reception" });
    expect(db.shipmentEvent.create.mock.calls[0][0].data).toEqual({ shipmentId: 1, type: "note", note: "Leave at reception", userId: FAKE_STAFF.id });
  });

  it("validates the note and the scope", async () => {
    db.shipment.findFirst.mockResolvedValue(null);
    const empty = await request(app).post("/api/shipments/1/notes").set(as(FAKE_ADMIN)).send({ note: "  " });
    const other = await request(app).post("/api/shipments/1/notes").set(as(FAKE_STAFF)).send({ note: "x" });
    const client = await request(app).post("/api/shipments/1/notes").set(as(FAKE_CLIENT)).send({ note: "x" });
    expect([empty.status, other.status, client.status]).toEqual([422, 404, 403]);
  });
});
