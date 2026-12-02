import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, orderRow, resetErpMocks } from "./helpers/erp";
import { shipmentRow } from "./helpers/logistics";
import { keys, linkedContact, PORTAL_COMPANY_ID, useClientPermissionsWithout } from "./helpers/portal";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });
const ORDER_SCOPE = { companyId: PORTAL_COMPANY_ID, status: { not: "draft" } };

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.contact.findFirst.mockResolvedValue(linkedContact());
});

describe("GET /api/portal/orders", () => {
  it("lists the company's non-draft orders in the portal shape", async () => {
    db.order.count.mockResolvedValue(1);
    db.order.findMany.mockResolvedValue([
      orderRow({
        status: "fulfilled",
        invoices: [{ id: 3, number: "INV-2026-0003", status: "sent", dueDate: new Date("2099-01-01T00:00:00.000Z") }],
        shipments: [{ id: 4, shipmentNumber: "SHP-2026-0004", status: "shipped" }],
      }),
    ]);

    const res = await request(app).get("/api/portal/orders?status=fulfilled").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(keys(res.body.data[0])).toEqual(
      ["cancelledAt", "confirmedAt", "createdAt", "fulfilledAt", "id", "invoice", "lineCount", "orderNumber", "shipment", "status", "subtotal"].sort()
    );
    expect(res.body.data[0]).toMatchObject({
      subtotal: 2397,
      lineCount: 2,
      invoice: { id: 3, number: "INV-2026-0003", status: "sent" },
      shipment: { id: 4, shipmentNumber: "SHP-2026-0004", status: "shipped" },
    });
    const args = db.order.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ AND: [ORDER_SCOPE, { status: "fulfilled" }] });
    expect(args.select.invoices.where).toEqual({ status: { notIn: ["draft", "cancelled"] } });
  });

  it("rejects draft as a filter and needs orders.view.own", async () => {
    expect((await request(app).get("/api/portal/orders?status=draft").set(as(FAKE_CLIENT))).status).toBe(422);
    useClientPermissionsWithout(db.rolePermission.findMany, "orders.view.own");
    expect((await request(app).get("/api/portal/orders").set(as(FAKE_CLIENT))).status).toBe(403);
  });

  it("is for clients only", async () => {
    expect((await request(app).get("/api/portal/orders").set(as(FAKE_STAFF))).status).toBe(403);
  });
});

describe("GET /api/portal/orders/:id", () => {
  it("returns the lines with product name and sku only", async () => {
    db.order.findFirst.mockResolvedValue(
      orderRow({ status: "confirmed", lines: [{ quantity: 2, unitPrice: 1149, lineTotal: 2298, product: { name: "Laptop", sku: "LAP-1" } }] })
    );

    const res = await request(app).get("/api/portal/orders/1").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(res.body.data.lines).toEqual([{ product: { name: "Laptop", sku: "LAP-1" }, quantity: 2, unitPrice: 1149, lineTotal: 2298 }]);
    expect(res.body.data).not.toHaveProperty("createdBy");
    expect(res.body.data).not.toHaveProperty("notes");
    expect(db.order.findFirst.mock.calls[0][0].where).toEqual({ AND: [ORDER_SCOPE, { id: 1 }] });
  });

  it("answers 404 for drafts and other companies' orders", async () => {
    db.order.findFirst.mockResolvedValue(null);
    const res = await request(app).get("/api/portal/orders/8").set(as(FAKE_CLIENT));
    expect(res.status).toBe(404);
  });
});

describe("portal shipments", () => {
  it("lists the company's shipments in the ClientShipment shape", async () => {
    db.shipment.count.mockResolvedValue(1);
    db.shipment.findMany.mockResolvedValue([shipmentRow({ companyId: PORTAL_COMPANY_ID, status: "shipped" })]);

    const res = await request(app).get("/api/portal/shipments?status=shipped").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(keys(res.body.data[0])).toEqual(
      ["carrier", "deliveredAt", "expectedDeliveryAt", "id", "isDelayed", "order", "shipmentNumber", "shippedAt", "status", "trackingNumber"].sort()
    );
    expect(res.body.data[0].order).toEqual({ id: 1, orderNumber: "ORD-2026-0001" });
    expect(db.shipment.findMany.mock.calls[0][0].where).toEqual({ AND: [{ companyId: PORTAL_COMPANY_ID }, { status: "shipped" }] });
  });

  it("returns one shipment, or 404 outside the company", async () => {
    db.shipment.findFirst.mockResolvedValueOnce(shipmentRow()).mockResolvedValueOnce(null);

    const ok = await request(app).get("/api/portal/shipments/1").set(as(FAKE_CLIENT));
    expect(ok.status).toBe(200);
    expect(ok.body.data).not.toHaveProperty("assignedTo");
    expect(db.shipment.findFirst.mock.calls[0][0].where).toEqual({ AND: [{ companyId: PORTAL_COMPANY_ID }, { id: 1 }] });

    expect((await request(app).get("/api/portal/shipments/2").set(as(FAKE_CLIENT))).status).toBe(404);
  });

  it("returns status and delay events without notes or users", async () => {
    db.shipment.findFirst.mockResolvedValue(shipmentRow());
    const at = new Date("2026-11-21T10:00:00.000Z");
    db.shipmentEvent.findMany.mockResolvedValue([{ type: "status_change", fromStatus: "pending", toStatus: "packed", at }]);

    const res = await request(app).get("/api/portal/shipments/1/timeline").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ type: "status_change", fromStatus: "pending", toStatus: "packed", at: at.toISOString(), note: null }]);
    expect(db.shipmentEvent.findMany.mock.calls[0][0].where).toEqual({
      shipmentId: 1,
      type: { in: ["status_change", "delay_flagged", "delay_cleared"] },
    });
  });

  it("answers 404 for another company's timeline without reading events", async () => {
    db.shipment.findFirst.mockResolvedValue(null);
    expect((await request(app).get("/api/portal/shipments/5/timeline").set(as(FAKE_CLIENT))).status).toBe(404);
    expect(db.shipmentEvent.findMany).not.toHaveBeenCalled();
  });

  it("needs shipments.view.own", async () => {
    useClientPermissionsWithout(db.rolePermission.findMany, "shipments.view.own");
    expect((await request(app).get("/api/portal/shipments").set(as(FAKE_CLIENT))).status).toBe(403);
  });
});
