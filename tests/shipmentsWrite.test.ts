import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";
import { shipmentRow } from "./helpers/logistics";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.shipment.findUnique.mockResolvedValue(shipmentRow());
});

describe("POST /api/shipments", () => {
  const confirmed = { status: "confirmed", companyId: 1, lines: [{ productId: 5, quantity: 2, itemIds: [] }] };

  it("picks in-stock items for a confirmed order, numbers it and writes the created event", async () => {
    db.order.findUnique.mockResolvedValue(confirmed);
    db.shipment.findFirst.mockResolvedValue(null);
    db.item.findMany.mockResolvedValue([{ id: 31, warehouseId: 1 }, { id: 32, warehouseId: 1 }]);
    db.$queryRaw.mockResolvedValue([{ last_value: 3 }]);
    db.shipment.create.mockResolvedValue({ id: 1 });

    const res = await request(app)
      .post("/api/shipments")
      .set(as(FAKE_ADMIN))
      .send({ orderId: 1, carrier: "UPS", expectedDeliveryAt: "2026-12-05" });

    expect(res.status).toBe(201);
    expect(db.$executeRaw).toHaveBeenCalled(); // stock lock
    const pick = db.item.findMany.mock.calls[0][0].where;
    expect(pick).toMatchObject({ productId: 5, status: "in_stock" });
    expect(pick.shipmentItems).toEqual({ none: { shipment: { status: { in: ["pending", "packed"] } } } });
    const data = db.shipment.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      shipmentNumber: `SHP-${new Date().getFullYear()}-0003`,
      orderId: 1,
      companyId: 1,
      carrier: "UPS",
      stockOnShip: true,
      createdById: FAKE_ADMIN.id,
      items: { createMany: { data: [{ itemId: 31, productId: 5 }, { itemId: 32, productId: 5 }] } },
    });
    expect(data.expectedDeliveryAt.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(db.shipmentEvent.createMany.mock.calls[0][0].data).toEqual([
      { shipmentId: 1, type: "created", toStatus: "pending", userId: FAKE_ADMIN.id },
    ]);
  });

  it("reuses the sold items of a fulfilled order without picking", async () => {
    db.order.findUnique.mockResolvedValue({ status: "fulfilled", companyId: 1, lines: [{ productId: 5, quantity: 2, itemIds: [40, 41] }] });
    db.shipment.findFirst.mockResolvedValue(null);
    db.shipment.create.mockResolvedValue({ id: 1 });

    const res = await request(app).post("/api/shipments").set(as(FAKE_ADMIN)).send({ orderId: 1 });

    expect(res.status).toBe(201);
    expect(db.item.findMany).not.toHaveBeenCalled();
    expect(db.shipment.create.mock.calls[0][0].data).toMatchObject({
      stockOnShip: false,
      items: { createMany: { data: [{ itemId: 40, productId: 5 }, { itemId: 41, productId: 5 }] } },
    });
  });

  it("writes an assigned event and checks the assignee", async () => {
    db.user.findFirst.mockResolvedValueOnce(null);
    const bad = await request(app).post("/api/shipments").set(as(FAKE_ADMIN)).send({ orderId: 1, assignedToId: 99 });
    expect(bad.status).toBe(422);
    expect(bad.body.errors.assignedToId).toBeDefined();

    db.user.findFirst.mockResolvedValue({ id: 3 });
    db.order.findUnique.mockResolvedValue({ status: "fulfilled", companyId: 1, lines: [] });
    db.shipment.findFirst.mockResolvedValue(null);
    db.shipment.create.mockResolvedValue({ id: 1 });
    const ok = await request(app).post("/api/shipments").set(as(FAKE_ADMIN)).send({ orderId: 1, assignedToId: 3 });
    expect(ok.status).toBe(201);
    expect(db.shipmentEvent.createMany.mock.calls[0][0].data[1]).toMatchObject({ type: "assigned", note: expect.stringMatching(/^Assigned to /) });
  });

  it("answers 409 when the order already has a shipment", async () => {
    db.order.findUnique.mockResolvedValue(confirmed);
    db.shipment.findFirst.mockResolvedValue({ shipmentNumber: "SHP-2026-0004" });

    const res = await request(app).post("/api/shipments").set(as(FAKE_ADMIN)).send({ orderId: 1 });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe("Order already has shipment SHP-2026-0004");
    expect(db.shipment.create).not.toHaveBeenCalled();
  });

  it.each(["draft", "cancelled"])("refuses %s orders", async (status) => {
    db.order.findUnique.mockResolvedValue({ ...confirmed, status });
    const res = await request(app).post("/api/shipments").set(as(FAKE_ADMIN)).send({ orderId: 1 });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/Only confirmed or fulfilled orders can be shipped/);
  });

  it("refuses with per-line errors when there isn't enough unpicked stock", async () => {
    db.order.findUnique.mockResolvedValue(confirmed);
    db.shipment.findFirst.mockResolvedValue(null);
    db.item.findMany.mockResolvedValue([{ id: 31, warehouseId: 1 }]);

    const res = await request(app).post("/api/shipments").set(as(FAKE_ADMIN)).send({ orderId: 1 });

    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ message: "Not enough stock", errors: { "lines.0": ["Only 1 in stock"] } });
    expect(db.shipment.create).not.toHaveBeenCalled();
  });

  it("answers 422 for an unknown order and 403 for staff and clients", async () => {
    db.order.findUnique.mockResolvedValue(null);
    const unknown = await request(app).post("/api/shipments").set(as(FAKE_ADMIN)).send({ orderId: 9 });
    const staff = await request(app).post("/api/shipments").set(as(FAKE_STAFF)).send({ orderId: 1 });
    const client = await request(app).post("/api/shipments").set(as(FAKE_CLIENT)).send({ orderId: 1 });

    expect(unknown.status).toBe(422);
    expect(unknown.body.errors.orderId).toEqual(["Order does not exist"]);
    expect([staff.status, client.status]).toEqual([403, 403]);
  });
});

describe("PATCH /api/shipments/:id", () => {
  it("lets managers change any field and logs reassignment", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ assignedToId: 3 }));
    db.user.findFirst.mockResolvedValue({ id: 2 });

    const res = await request(app)
      .patch("/api/shipments/1")
      .set(as(FAKE_ADMIN))
      .send({ assignedToId: 2, expectedDeliveryAt: "", carrier: "DHL" });

    expect(res.status).toBe(200);
    expect(db.shipment.update.mock.calls[0][0]).toMatchObject({ where: { id: 1 }, data: { assignedToId: 2, expectedDeliveryAt: null, carrier: "DHL" } });
    expect(db.shipmentEvent.create.mock.calls[0][0].data).toMatchObject({ shipmentId: 1, type: "assigned", userId: FAKE_ADMIN.id });
  });

  it("lets staff change notes, tracking and carrier on assigned shipments only", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow());

    const ok = await request(app).patch("/api/shipments/1").set(as(FAKE_STAFF)).send({ notes: "Call first", trackingNumber: "1Z1", carrier: "UPS" });
    const other = await request(app).patch("/api/shipments/1").set(as(FAKE_STAFF)).send({ notes: "x", assignedToId: 3 });
    const date = await request(app).patch("/api/shipments/1").set(as(FAKE_STAFF)).send({ expectedDeliveryAt: "2026-12-01" });

    expect(ok.status).toBe(200);
    expect(db.shipment.findFirst.mock.calls[0][0].where.AND[0]).toEqual({ assignedToId: FAKE_STAFF.id });
    expect([other.status, date.status]).toEqual([403, 403]);
    expect(db.shipment.update).toHaveBeenCalledTimes(1);
    expect(db.shipmentEvent.create).not.toHaveBeenCalled();
  });

  it("answers 404 to staff for shipments not assigned to them and 403 to clients", async () => {
    db.shipment.findFirst.mockResolvedValue(null);
    const staff = await request(app).patch("/api/shipments/2").set(as(FAKE_STAFF)).send({ notes: "x" });
    const client = await request(app).patch("/api/shipments/2").set(as(FAKE_CLIENT)).send({ notes: "x" });
    expect([staff.status, client.status]).toEqual([404, 403]);
  });
});

describe("DELETE /api/shipments/:id", () => {
  it("deletes a pending shipment, releasing its items", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ status: "packed" }));
    db.stockMovement.count.mockResolvedValue(0);
    db.shipment.deleteMany.mockResolvedValue({ count: 1 });

    const res = await request(app).delete("/api/shipments/1").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toBeNull();
    expect(db.shipment.deleteMany).toHaveBeenCalledWith({ where: { id: 1, status: { in: ["pending", "packed"] } } });
  });

  it("refuses shipped shipments and ones that already sold stock", async () => {
    db.shipment.findFirst.mockResolvedValueOnce(shipmentRow({ status: "shipped" })).mockResolvedValueOnce(shipmentRow({ status: "packed" }));
    db.stockMovement.count.mockResolvedValue(2);

    const shipped = await request(app).delete("/api/shipments/1").set(as(FAKE_ADMIN));
    const sold = await request(app).delete("/api/shipments/1").set(as(FAKE_ADMIN));

    expect(shipped.status).toBe(422);
    expect(shipped.body.message).toMatch(/Only pending or packed/);
    expect(sold.status).toBe(422);
    expect(sold.body.message).toMatch(/already sold its items/);
    expect(db.shipment.deleteMany).not.toHaveBeenCalled();
  });

  it("is for managers only", async () => {
    const res = await request(app).delete("/api/shipments/1").set(as(FAKE_STAFF));
    expect(res.status).toBe(403);
  });
});
