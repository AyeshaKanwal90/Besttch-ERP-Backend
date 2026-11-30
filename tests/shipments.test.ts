import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";
import { eventRow, shipmentRow } from "./helpers/logistics";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("GET /api/shipments", () => {
  it("lists every shipment for admins with refs, itemCount and overdue", async () => {
    db.shipment.count.mockResolvedValue(1);
    db.shipment.findMany.mockResolvedValue([shipmentRow({ expectedDeliveryAt: new Date("2000-01-01T00:00:00.000Z") })]);

    const res = await request(app)
      .get("/api/shipments?status=pending&carrier=ups&assignedToId=unassigned&delayed=false&sort=expectedDeliveryAt&direction=asc&search=SHP")
      .set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({
      shipmentNumber: "SHP-2026-0001",
      order: { id: 1, orderNumber: "ORD-2026-0001", status: "confirmed" },
      company: { id: 1, name: "Northwind" },
      assignedTo: { id: 3 },
      itemCount: 2,
      overdue: true,
    });
    expect(res.body.meta).toEqual({ current_page: 1, per_page: 15, total: 1, last_page: 1 });
    const args = db.shipment.findMany.mock.calls[0][0];
    expect(args.where.AND[0]).toEqual({});
    expect(args.where.AND).toEqual(
      expect.arrayContaining([
        { status: "pending" },
        { carrier: { equals: "ups", mode: "insensitive" } },
        { assignedToId: null },
        { isDelayed: false },
      ])
    );
    expect(args.orderBy[0]).toEqual({ expectedDeliveryAt: { sort: "asc", nulls: "last" } });
  });

  it("limits staff to shipments assigned to them", async () => {
    db.shipment.count.mockResolvedValue(0);
    db.shipment.findMany.mockResolvedValue([]);

    const res = await request(app).get("/api/shipments").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(db.shipment.findMany.mock.calls[0][0].where.AND[0]).toEqual({ assignedToId: FAKE_STAFF.id });
  });

  it("gives clients their company's shipments in the client shape", async () => {
    db.contact.findFirst.mockResolvedValue({ companyId: 7 });
    db.shipment.count.mockResolvedValue(1);
    db.shipment.findMany.mockResolvedValue([shipmentRow({ companyId: 7 })]);

    const res = await request(app).get("/api/shipments").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(db.contact.findFirst.mock.calls[0][0].where).toEqual({ userId: FAKE_CLIENT.id, deletedAt: null });
    expect(db.shipment.findMany.mock.calls[0][0].where.AND[0]).toEqual({ companyId: 7 });
    expect(Object.keys(res.body.data[0]).sort()).toEqual(
      ["carrier", "deliveredAt", "expectedDeliveryAt", "id", "isDelayed", "order", "shipmentNumber", "shippedAt", "status", "trackingNumber"].sort()
    );
    expect(res.body.data[0].order).toEqual({ orderNumber: "ORD-2026-0001" });
  });

  it("shows nothing to a client without a linked contact", async () => {
    db.contact.findFirst.mockResolvedValue(null);
    db.shipment.count.mockResolvedValue(0);
    db.shipment.findMany.mockResolvedValue([]);

    await request(app).get("/api/shipments").set(as(FAKE_CLIENT));

    expect(db.shipment.findMany.mock.calls[0][0].where.AND[0]).toEqual({ id: -1 });
  });

  it("validates the filters", async () => {
    const res = await request(app).get("/api/shipments?status=lost&sort=carrier").set(as(FAKE_ADMIN));
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.errors)).toEqual(expect.arrayContaining(["status", "sort"]));
  });
});

describe("GET /api/shipments/carriers", () => {
  it("returns the distinct carriers in scope", async () => {
    db.shipment.findMany.mockResolvedValue([{ carrier: "DHL" }, { carrier: "UPS" }]);

    const res = await request(app).get("/api/shipments/carriers").set(as(FAKE_STAFF));

    expect(res.body.data).toEqual(["DHL", "UPS"]);
    const args = db.shipment.findMany.mock.calls[0][0];
    expect(args.distinct).toEqual(["carrier"]);
    expect(args.where.AND).toEqual([{ assignedToId: FAKE_STAFF.id }, { carrier: { not: null } }]);
  });
});

describe("GET /api/shipments/:id", () => {
  it("returns the detail with items, warehouse and stockOnShip", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow({ warehouse: { id: 1, name: "Main" } }));

    const res = await request(app).get("/api/shipments/1").set(as(FAKE_SUPER_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ stockOnShip: true, warehouse: { id: 1, name: "Main" }, overdue: false });
    expect(res.body.data.items[0]).toEqual({
      id: 1,
      item: { id: 31, itemCode: "BT-31", serialNumber: "SN-31", status: "in_stock" },
      product: { id: 5, sku: "LAP-1", name: "Laptop" },
    });
  });

  it("answers 404 for shipments outside the caller's scope", async () => {
    db.shipment.findFirst.mockResolvedValue(null);

    const res = await request(app).get("/api/shipments/5").set(as(FAKE_STAFF));

    expect(res.status).toBe(404);
    expect(db.shipment.findFirst.mock.calls[0][0].where.AND).toEqual([{ assignedToId: FAKE_STAFF.id }, { id: 5 }]);
  });

  it("gives clients the client shape", async () => {
    db.contact.findFirst.mockResolvedValue({ companyId: 1 });
    db.shipment.findFirst.mockResolvedValue(shipmentRow());

    const res = await request(app).get("/api/shipments/1").set(as(FAKE_CLIENT));

    expect(res.body.data.items).toBeUndefined();
    expect(res.body.data.notes).toBeUndefined();
    expect(res.body.data).toMatchObject({ shipmentNumber: "SHP-2026-0001", trackingNumber: "1Z999" });
  });
});

describe("GET /api/shipments/:id/timeline", () => {
  it("returns every event to internal users", async () => {
    db.shipment.findFirst.mockResolvedValue({ id: 1 });
    db.shipmentEvent.findMany.mockResolvedValue([eventRow(), eventRow({ id: 2, type: "note", note: "Fragile" })]);

    const res = await request(app).get("/api/shipments/1/timeline").set(as(FAKE_ADMIN));

    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[1]).toMatchObject({ type: "note", note: "Fragile", user: { id: 2 } });
    expect(db.shipmentEvent.findMany.mock.calls[0][0].where).toEqual({ shipmentId: 1 });
  });

  it("hides notes and names from clients", async () => {
    db.contact.findFirst.mockResolvedValue({ companyId: 1 });
    db.shipment.findFirst.mockResolvedValue({ id: 1 });
    db.shipmentEvent.findMany.mockResolvedValue([eventRow({ type: "status_change", fromStatus: "pending", toStatus: "packed", note: "Boxed" })]);

    const res = await request(app).get("/api/shipments/1/timeline").set(as(FAKE_CLIENT));

    expect(res.body.data[0]).toMatchObject({ type: "status_change", note: null, user: null });
    expect(db.shipmentEvent.findMany.mock.calls[0][0].where.type).toEqual({ in: ["status_change", "delay_flagged", "delay_cleared"] });
  });
});

describe("GET /api/shipments/board", () => {
  it("returns the four columns, scoped to staff's assigned shipments", async () => {
    db.shipment.findMany.mockImplementation(async (args: { where: { AND: Array<{ status?: string }> } }) =>
      args.where.AND.some((part) => part.status === "packed") ? [shipmentRow({ status: "packed" })] : []
    );

    const res = await request(app).get("/api/shipments/board?deliveredDays=7").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data.columns.map((c: { status: string; count: number }) => [c.status, c.count])).toEqual([
      ["pending", 0],
      ["packed", 1],
      ["shipped", 0],
      ["delivered", 0],
    ]);
    const calls = db.shipment.findMany.mock.calls.map((call) => call[0]);
    expect(calls[0].where.AND[0]).toEqual({ assignedToId: FAKE_STAFF.id });
    expect(calls[0].orderBy[0]).toEqual({ expectedDeliveryAt: { sort: "asc", nulls: "last" } });
    const since = calls[3].where.AND[5].deliveredAt.gte.getTime();
    expect(Date.now() - since).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
  });

  it("refuses clients", async () => {
    const res = await request(app).get("/api/shipments/board").set(as(FAKE_CLIENT));
    expect(res.status).toBe(403);
  });
});
