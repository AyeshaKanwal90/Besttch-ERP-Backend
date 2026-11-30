import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, orderRow, resetErpMocks } from "./helpers/erp";

/** How orders and their shipment work together. */
const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.item.groupBy.mockResolvedValue([]);
  db.orderLine.groupBy.mockResolvedValue([]);
});

describe("orders and shipments", () => {
  it("shows the order's latest shipment", async () => {
    db.order.findUnique.mockResolvedValue(orderRow({ shipments: [{ id: 4, shipmentNumber: "SHP-2026-0004", status: "packed" }] }));
    db.order.count.mockResolvedValue(1);
    db.order.findMany.mockResolvedValue([orderRow()]);

    const detail = await request(app).get("/api/orders/1").set(as(FAKE_STAFF));
    const list = await request(app).get("/api/orders").set(as(FAKE_STAFF));

    expect(detail.body.data.shipment).toEqual({ id: 4, shipmentNumber: "SHP-2026-0004", status: "packed" });
    expect(list.body.data[0].shipment).toBeNull();
    expect(db.order.findMany.mock.calls[0][0].select.shipments).toEqual({
      select: { id: true, shipmentNumber: true, status: true },
      orderBy: { id: "desc" },
      take: 1,
    });
  });

  it("refuses to fulfil an order that ships with a pending or packed shipment", async () => {
    db.shipment.findFirst.mockResolvedValue({ shipmentNumber: "SHP-2026-0002" });

    const res = await request(app).post("/api/orders/1/fulfil").set(as(FAKE_STAFF));

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("This order ships with SHP-2026-0002; mark the shipment shipped instead");
    expect(db.shipment.findFirst.mock.calls[0][0].where).toEqual({ orderId: 1, status: { in: ["pending", "packed"] } });
    expect(db.order.updateMany).not.toHaveBeenCalled();
  });

  it("refuses to cancel an order with a pending or packed shipment", async () => {
    db.shipment.findFirst.mockResolvedValue({ shipmentNumber: "SHP-2026-0002" });

    const res = await request(app).post("/api/orders/1/cancel").set(as(FAKE_ADMIN)).send({ reason: "x" });

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Delete the shipment first");
    expect(db.order.updateMany).not.toHaveBeenCalled();
  });

  it("still cancels orders without an open shipment", async () => {
    db.shipment.findFirst.mockResolvedValue(null);
    db.order.updateMany.mockResolvedValue({ count: 1 });
    db.order.findUnique.mockResolvedValue(orderRow({ status: "cancelled" }));

    const res = await request(app).post("/api/orders/1/cancel").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(db.$executeRaw).toHaveBeenCalled();
  });
});
