import request from "supertest";
import { Prisma } from "@prisma/client";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });
const D = (value: string | number) => new Prisma.Decimal(value);
const northwind = { id: 1, name: "Northwind" };
const contoso = { id: 2, name: "Contoso" };

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

const sum = (rows: Record<string, number>[], key: string) => Math.round(rows.reduce((total, row) => total + row[key], 0) * 100) / 100;

describe("report access", () => {
  it.each(["/api/reports/revenue", "/api/reports/orders", "/api/reports/stock"])("refuses staff and clients on %s", async (path) => {
    for (const user of [FAKE_STAFF, FAKE_CLIENT]) {
      expect((await request(app).get(path).set(as(user))).status).toBe(403);
    }
  });

  it("answers 422 for a reversed or too long range", async () => {
    const reversed = await request(app).get("/api/reports/revenue?from=2026-12-02&to=2026-12-01").set(as(FAKE_ADMIN));
    const tooLong = await request(app).get("/api/reports/orders?from=2020-01-01&to=2026-01-01").set(as(FAKE_ADMIN));
    const badGroup = await request(app).get("/api/reports/stock?groupBy=year").set(as(FAKE_ADMIN));
    expect([reversed.status, tooLong.status, badGroup.status]).toEqual([422, 422, 422]);
    expect(db.invoice.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/reports/revenue", () => {
  it("totals invoices and payments and fills the series with zeros", async () => {
    db.invoice.findMany.mockResolvedValue([
      { id: 1, status: "paid", issueDate: new Date("2026-11-02T00:00:00Z"), dueDate: new Date("2026-12-02T00:00:00Z"), total: D(100), tax: D(8), amountPaid: D(100), company: northwind },
      { id: 2, status: "sent", issueDate: new Date("2026-11-04T00:00:00Z"), dueDate: new Date("2026-11-05T00:00:00Z"), total: D("250.50"), tax: D(20), amountPaid: D(50), company: contoso },
      { id: 3, status: "sent", issueDate: new Date("2026-11-04T00:00:00Z"), dueDate: new Date("2099-01-01T00:00:00Z"), total: D(40), tax: D(0), amountPaid: D(0), company: northwind },
    ]);
    db.payment.findMany.mockResolvedValue([
      { amount: D(100), method: "card", paidAt: new Date(2026, 10, 2, 14), invoice: { company: northwind } },
      { amount: D(50), method: "cash", paidAt: new Date(2026, 10, 3, 9), invoice: { company: contoso } },
    ]);

    const res = await request(app).get("/api/reports/revenue?from=2026-11-01&to=2026-11-05").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.range).toEqual({ from: "2026-11-01", to: "2026-11-05", groupBy: "day" });
    expect(data.currency).toBe("USD");
    expect(data.totals).toEqual({ invoiced: 390.5, paid: 150, outstanding: 240.5, overdue: 200.5, taxInvoiced: 28, invoiceCount: 3, paymentCount: 2 });
    expect(data.series).toEqual([
      { period: "2026-11-01", invoiced: 0, paid: 0 },
      { period: "2026-11-02", invoiced: 100, paid: 100 },
      { period: "2026-11-03", invoiced: 0, paid: 50 },
      { period: "2026-11-04", invoiced: 290.5, paid: 0 },
      { period: "2026-11-05", invoiced: 0, paid: 0 },
    ]);
    expect(sum(data.series, "invoiced")).toBe(data.totals.invoiced);
    expect(sum(data.series, "paid")).toBe(data.totals.paid);
    expect(data.byCompany).toEqual([
      { company: contoso, invoiced: 250.5, paid: 50, outstanding: 200.5 },
      { company: northwind, invoiced: 140, paid: 100, outstanding: 40 },
    ]);
    expect(data.byMethod).toEqual([
      { method: "cash", amount: 50, count: 1 },
      { method: "bank_transfer", amount: 0, count: 0 },
      { method: "card", amount: 100, count: 1 },
      { method: "check", amount: 0, count: 0 },
      { method: "other", amount: 0, count: 0 },
    ]);

    const invoiceArgs = db.invoice.findMany.mock.calls[0][0];
    expect(invoiceArgs.where).toMatchObject({ status: { notIn: ["draft", "cancelled"] } });
    expect(invoiceArgs.where.issueDate).toEqual({ gte: new Date("2026-11-01T00:00:00Z"), lte: new Date("2026-11-05T00:00:00Z") });
    expect(db.payment.findMany.mock.calls[0][0].where.paidAt).toEqual({ gte: new Date(2026, 10, 1), lt: new Date(2026, 10, 6) });
  });

  it("groups by month and filters by company", async () => {
    db.invoice.findMany.mockResolvedValue([]);
    db.payment.findMany.mockResolvedValue([{ amount: D(10), method: "card", paidAt: new Date(2026, 1, 3), invoice: { company: northwind } }]);

    const res = await request(app).get("/api/reports/revenue?from=2026-01-15&to=2026-03-10&groupBy=month&companyId=1").set(as(FAKE_SUPER_ADMIN));

    expect(res.body.data.series).toEqual([
      { period: "2026-01", invoiced: 0, paid: 0 },
      { period: "2026-02", invoiced: 0, paid: 10 },
      { period: "2026-03", invoiced: 0, paid: 0 },
    ]);
    expect(db.invoice.findMany.mock.calls[0][0].where.companyId).toBe(1);
    expect(db.payment.findMany.mock.calls[0][0].where.invoice).toEqual({ companyId: 1 });
  });
});

describe("GET /api/reports/orders", () => {
  it("counts every order but values only confirmed and fulfilled ones", async () => {
    db.order.findMany.mockResolvedValue([
      { id: 1, status: "draft", subtotal: D(500), createdAt: new Date(2026, 10, 2, 10), company: northwind },
      { id: 2, status: "confirmed", subtotal: D(300), createdAt: new Date(2026, 10, 2, 11), company: northwind },
      { id: 3, status: "fulfilled", subtotal: D(100), createdAt: new Date(2026, 10, 10), company: contoso },
      { id: 4, status: "cancelled", subtotal: D(50), createdAt: new Date(2026, 10, 10), company: contoso },
    ]);
    db.orderLine.findMany.mockResolvedValue([
      { quantity: 2, lineTotal: D(200), product: { id: 5, sku: "LAP", name: "Laptop" } },
      { quantity: 1, lineTotal: D(100), product: { id: 6, sku: "MOU", name: "Mouse" } },
      { quantity: 1, lineTotal: D(100), product: { id: 5, sku: "LAP", name: "Laptop" } },
    ]);

    const res = await request(app).get("/api/reports/orders?from=2026-11-01&to=2026-11-15&groupBy=week").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.totals).toEqual({
      count: 4,
      value: 400,
      averageValue: 200,
      byStatus: [
        { status: "draft", count: 1, value: 500 },
        { status: "confirmed", count: 1, value: 300 },
        { status: "fulfilled", count: 1, value: 100 },
        { status: "cancelled", count: 1, value: 50 },
      ],
    });
    expect(data.series).toEqual([
      { period: "2026-10-26", count: 0, value: 0 },
      { period: "2026-11-02", count: 2, value: 300 },
      { period: "2026-11-09", count: 2, value: 100 },
    ]);
    expect(sum(data.series, "count")).toBe(data.totals.count);
    expect(sum(data.series, "value")).toBe(data.totals.value);
    expect(data.topProducts).toEqual([
      { product: { id: 5, sku: "LAP", name: "Laptop" }, quantity: 3, value: 300 },
      { product: { id: 6, sku: "MOU", name: "Mouse" }, quantity: 1, value: 100 },
    ]);
    expect(data.topCompanies).toEqual([
      { company: northwind, orders: 1, value: 300 },
      { company: contoso, orders: 1, value: 100 },
    ]);
    expect(db.orderLine.findMany.mock.calls[0][0].where.order.status).toEqual({ in: ["confirmed", "fulfilled"] });
  });

  it("answers zeros for an empty range", async () => {
    db.order.findMany.mockResolvedValue([]);
    db.orderLine.findMany.mockResolvedValue([]);

    const res = await request(app).get("/api/reports/orders?from=2026-11-01&to=2026-11-02").set(as(FAKE_ADMIN));

    expect(res.body.data.totals).toMatchObject({ count: 0, value: 0, averageValue: 0 });
    expect(res.body.data.series).toEqual([
      { period: "2026-11-01", count: 0, value: 0 },
      { period: "2026-11-02", count: 0, value: 0 },
    ]);
  });
});

describe("GET /api/reports/stock", () => {
  function stockData() {
    db.item.groupBy.mockResolvedValue([{ productId: 5, warehouseId: 1, _sum: { price: D(300) }, _count: { _all: 3 } }]);
    db.product.findMany.mockResolvedValue([{ id: 5, name: "Laptop", sku: "LAP", category: null }]);
    db.warehouse.findMany.mockResolvedValue([{ id: 1, name: "Main", code: "MAIN" }]);
    db.$queryRaw.mockResolvedValue([{ id: 7 }, { id: 8 }]);
    db.product.count.mockResolvedValue(4);
    db.stockMovement.findMany.mockResolvedValue([
      { type: "in", reason: "receive", quantity: 5, createdAt: new Date(2026, 10, 1, 9), fromWarehouseId: null, toWarehouseId: null },
      { type: "out", reason: "sale", quantity: 2, createdAt: new Date(2026, 10, 2, 9), fromWarehouseId: null, toWarehouseId: null },
      { type: "transfer", reason: "transfer", quantity: 1, createdAt: new Date(2026, 10, 2, 10), fromWarehouseId: 1, toWarehouseId: 2 },
    ]);
  }

  it("returns the valuation, movements and counts", async () => {
    stockData();

    const res = await request(app).get("/api/reports/stock?from=2026-11-01&to=2026-11-03").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.valuation).toMatchObject({ totalValue: "300.00", totalUnits: 3 });
    expect(data.movements.in).toBe(5);
    expect(data.movements.out).toBe(2);
    expect(data.movements.byReason).toEqual(expect.arrayContaining([{ reason: "receive", quantity: 5 }, { reason: "transfer", quantity: 1 }, { reason: "damage", quantity: 0 }]));
    expect(data.series).toEqual([
      { period: "2026-11-01", in: 5, out: 0 },
      { period: "2026-11-02", in: 0, out: 2 },
      { period: "2026-11-03", in: 0, out: 0 },
    ]);
    expect(data.lowStockCount).toBe(2);
    expect(data.outOfStockCount).toBe(4);
  });

  it("counts transfers out of the chosen warehouse", async () => {
    stockData();

    const res = await request(app).get("/api/reports/stock?from=2026-11-01&to=2026-11-03&warehouseId=1&categoryId=3").set(as(FAKE_ADMIN));

    expect(res.body.data.movements).toMatchObject({ in: 5, out: 3 });
    const where = db.stockMovement.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([{ warehouseId: 1 }, { fromWarehouseId: 1 }, { toWarehouseId: 1 }]);
    expect(where.product).toEqual({ categoryId: 3 });
    expect(db.item.groupBy.mock.calls[0][0].where).toMatchObject({ warehouseId: 1, product: { categoryId: 3 } });
    expect(db.product.count.mock.calls[0][0].where).toMatchObject({ categoryId: 3, items: { none: { status: "in_stock", warehouseId: 1 } } });
  });
});
