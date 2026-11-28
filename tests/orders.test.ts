import request from "supertest";
import { Prisma } from "@prisma/client";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, orderRow, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.item.groupBy.mockResolvedValue([
    { productId: 5, _count: { _all: 4 } },
    { productId: 6, _count: { _all: 10 } },
  ]);
  db.orderLine.groupBy.mockResolvedValue([{ productId: 5, _sum: { quantity: 3 } }]);
});

describe("order access", () => {
  it.each([
    ["get", "/api/orders"],
    ["get", "/api/orders/1"],
    ["post", "/api/orders"],
    ["patch", "/api/orders/1"],
    ["post", "/api/orders/1/cancel"],
  ] as const)("answers 403 to clients on %s %s", async (method, path) => {
    const res = await request(app)[method](path).set(as(FAKE_CLIENT)).send({});
    expect(res.status).toBe(403);
  });

  it("does not let staff create, edit or cancel orders", async () => {
    const results = await Promise.all([
      request(app).post("/api/orders").set(as(FAKE_STAFF)).send({ companyId: 1 }),
      request(app).patch("/api/orders/1").set(as(FAKE_STAFF)).send({ notes: "x" }),
      request(app).post("/api/orders/1/cancel").set(as(FAKE_STAFF)),
    ]);
    expect(results.map((r) => r.status)).toEqual([403, 403, 403]);
  });
});

describe("GET /api/orders", () => {
  it("lists orders with money as numbers and the latest invoice", async () => {
    db.order.count.mockResolvedValue(1);
    db.order.findMany.mockResolvedValue([
      orderRow({
        status: "fulfilled",
        subtotal: new Prisma.Decimal("1234.50"),
        invoices: [{ id: 3, number: "INV-2026-0002", status: "sent", dueDate: new Date("2000-01-01") }],
      }),
    ]);

    const res = await request(app).get("/api/orders?status=fulfilled&sort=subtotal&direction=asc&search=north").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({
      orderNumber: "ORD-2026-0001",
      subtotal: 1234.5,
      lineCount: 2,
      company: { id: 1, name: "Northwind" },
      contact: { id: 1, fullName: "Maria Lopez", email: "maria@northwind.test" },
      // Past its due date, so reported as overdue.
      invoice: { id: 3, number: "INV-2026-0002", status: "overdue" },
    });
    expect(res.body.meta).toEqual({ current_page: 1, per_page: 15, total: 1, last_page: 1 });
    const args = db.order.findMany.mock.calls[0][0];
    expect(args.orderBy[0]).toEqual({ subtotal: "asc" });
    expect(args.where.AND).toContainEqual({ status: "fulfilled" });
  });

  it("filters by creation date with an inclusive end day", async () => {
    db.order.count.mockResolvedValue(0);
    db.order.findMany.mockResolvedValue([]);

    await request(app).get("/api/orders?from=2026-11-01&to=2026-11-30").set(as(FAKE_ADMIN));

    const range = db.order.findMany.mock.calls[0][0].where.AND[3].createdAt;
    expect(range.gte.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(range.lt.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});

describe("GET /api/orders/:id", () => {
  it("returns lines with stock and availability net of other confirmed orders", async () => {
    db.order.findUnique.mockResolvedValue(orderRow());

    const res = await request(app).get("/api/orders/1").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data.lines[0]).toMatchObject({ product: { id: 5, sku: "LAP-1" }, quantity: 2, unitPrice: 1149, lineTotal: 2298, inStock: 4, available: 1 });
    expect(res.body.data.lines[1]).toMatchObject({ inStock: 10, available: 10 });
    expect(db.orderLine.groupBy.mock.calls[0][0].where.order).toEqual({ status: "confirmed", id: { not: 1 } });
  });

  it("answers 404 for unknown orders", async () => {
    db.order.findUnique.mockResolvedValue(null);
    const res = await request(app).get("/api/orders/99").set(as(FAKE_ADMIN));
    expect(res.status).toBe(404);
  });
});

describe("POST /api/orders", () => {
  it("creates a numbered draft with default prices and rounded totals", async () => {
    db.company.findFirst.mockResolvedValue({ id: 1 });
    db.contact.findFirst.mockResolvedValue({ companyId: 1 });
    db.product.findMany.mockResolvedValue([
      { id: 5, unitPrice: new Prisma.Decimal("1149.00"), isActive: true },
      { id: 6, unitPrice: new Prisma.Decimal("99.00"), isActive: true },
    ]);
    db.$queryRaw.mockResolvedValue([{ last_value: 7 }]);
    db.order.create.mockResolvedValue({ id: 1 });
    db.order.findUnique.mockResolvedValue(orderRow({ orderNumber: "ORD-2026-0007" }));

    const res = await request(app)
      .post("/api/orders")
      .set(as(FAKE_ADMIN))
      .send({ companyId: 1, contactId: 1, lines: [{ productId: 5, quantity: 2 }, { productId: 6, quantity: 3, unitPrice: 10.005 }] });

    // 10.005 has more than 2 decimals.
    expect(res.status).toBe(422);

    const ok = await request(app)
      .post("/api/orders")
      .set(as(FAKE_ADMIN))
      .send({ companyId: 1, contactId: 1, lines: [{ productId: 5, quantity: 2 }, { productId: 6, quantity: 3, unitPrice: 10.25 }] });

    expect(ok.status).toBe(201);
    const data = db.order.create.mock.calls[0][0].data;
    expect(data.orderNumber).toBe(`ORD-${new Date().getFullYear()}-0007`);
    expect(data.subtotal.toString()).toBe("2328.75");
    expect(data.createdById).toBe(FAKE_ADMIN.id);
    expect(data.lines.create.map((l: { unitPrice: Prisma.Decimal; lineTotal: Prisma.Decimal }) => [l.unitPrice.toString(), l.lineTotal.toString()])).toEqual([
      ["1149", "2298"],
      ["10.25", "30.75"],
    ]);
  });

  it("refuses a contact from another company", async () => {
    db.company.findFirst.mockResolvedValue({ id: 1 });
    db.contact.findFirst.mockResolvedValue({ companyId: 2 });

    const res = await request(app).post("/api/orders").set(as(FAKE_ADMIN)).send({ companyId: 1, contactId: 9 });

    expect(res.status).toBe(422);
    expect(res.body.errors.contactId).toEqual(["Contact does not belong to this company"]);
    expect(db.order.create).not.toHaveBeenCalled();
  });

  it("validates the lines", async () => {
    db.company.findFirst.mockResolvedValue({ id: 1 });
    db.product.findMany.mockResolvedValue([]);

    const bad = await request(app).post("/api/orders").set(as(FAKE_ADMIN)).send({ companyId: 1, lines: [{ productId: 5, quantity: 0 }] });
    const unknown = await request(app).post("/api/orders").set(as(FAKE_ADMIN)).send({ companyId: 1, lines: [{ productId: 5, quantity: 1 }] });

    expect(bad.status).toBe(422);
    expect(bad.body.errors["lines.0.quantity"]).toBeDefined();
    expect(unknown.status).toBe(422);
    expect(unknown.body.errors["lines.0.productId"]).toEqual(["Product does not exist"]);
  });
});

describe("PATCH /api/orders/:id", () => {
  it("replaces the lines of a draft", async () => {
    db.order.findUnique
      .mockResolvedValueOnce({ status: "draft", companyId: 1, contactId: null })
      .mockResolvedValue(orderRow());
    db.product.findMany.mockResolvedValue([{ id: 6, unitPrice: new Prisma.Decimal(99), isActive: true }]);
    db.order.updateMany.mockResolvedValue({ count: 1 });

    const res = await request(app).patch("/api/orders/1").set(as(FAKE_SUPER_ADMIN)).send({ notes: "Rush", lines: [{ productId: 6, quantity: 2 }] });

    expect(res.status).toBe(200);
    expect(db.order.updateMany.mock.calls[0][0].where).toEqual({ id: 1, status: "draft" });
    expect(db.order.updateMany.mock.calls[0][0].data.subtotal.toString()).toBe("198");
    expect(db.orderLine.deleteMany).toHaveBeenCalledWith({ where: { orderId: 1 } });
    expect(db.orderLine.createMany.mock.calls[0][0].data[0]).toMatchObject({ orderId: 1, productId: 6, quantity: 2 });
  });

  it("refuses to edit an order that isn't a draft", async () => {
    db.order.findUnique.mockResolvedValue({ status: "confirmed", companyId: 1, contactId: null });

    const res = await request(app).patch("/api/orders/1").set(as(FAKE_ADMIN)).send({ notes: "x" });

    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/Only draft orders can be edited/);
    expect(db.order.updateMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/orders/:id/cancel", () => {
  it("cancels a draft or confirmed order with a reason", async () => {
    db.order.updateMany.mockResolvedValue({ count: 1 });
    db.order.findUnique.mockResolvedValue(orderRow({ status: "cancelled", cancelReason: "Changed mind" }));

    const res = await request(app).post("/api/orders/1/cancel").set(as(FAKE_ADMIN)).send({ reason: "Changed mind" });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: "cancelled", cancelReason: "Changed mind" });
    expect(db.order.updateMany.mock.calls[0][0].where).toEqual({ id: 1, status: { in: ["draft", "confirmed"] } });
  });

  it("refuses fulfilled orders", async () => {
    db.order.updateMany.mockResolvedValue({ count: 0 });
    db.order.findUnique.mockResolvedValue({ status: "fulfilled" });

    const res = await request(app).post("/api/orders/1/cancel").set(as(FAKE_ADMIN));

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Fulfilled orders can't be cancelled");
  });
});
