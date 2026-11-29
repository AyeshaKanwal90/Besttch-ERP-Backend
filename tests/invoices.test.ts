import request from "supertest";
import { Prisma } from "@prisma/client";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { invoiceRow, MockPrisma, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });
const D = (value: string | number) => new Prisma.Decimal(value);

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("invoice access", () => {
  it.each([
    ["get", "/api/invoices"],
    ["get", "/api/invoices/export"],
    ["get", "/api/invoices/1"],
    ["get", "/api/invoices/1/pdf"],
    ["post", "/api/invoices"],
    ["patch", "/api/invoices/1"],
    ["post", "/api/invoices/1/issue"],
    ["post", "/api/invoices/1/send"],
    ["post", "/api/invoices/1/payments"],
    ["post", "/api/invoices/1/mark-paid"],
    ["post", "/api/invoices/1/cancel"],
    ["delete", "/api/invoices/1"],
  ] as const)("answers 403 to clients on %s %s", async (method, path) => {
    const res = await request(app)[method](path).set(as(FAKE_CLIENT)).send({});
    expect(res.status).toBe(403);
  });

  it("lets staff read but refuses every financial write", async () => {
    db.invoice.count.mockResolvedValue(0);
    db.invoice.findMany.mockResolvedValue([]);
    const read = await request(app).get("/api/invoices").set(as(FAKE_STAFF));
    expect(read.status).toBe(200);

    const writes = await Promise.all([
      request(app).post("/api/invoices").set(as(FAKE_STAFF)).send({ companyId: 1 }),
      request(app).patch("/api/invoices/1").set(as(FAKE_STAFF)).send({}),
      request(app).post("/api/invoices/1/issue").set(as(FAKE_STAFF)),
      request(app).post("/api/invoices/1/send").set(as(FAKE_STAFF)),
      request(app).post("/api/invoices/1/payments").set(as(FAKE_STAFF)).send({ amount: 1, method: "cash" }),
      request(app).post("/api/invoices/1/mark-paid").set(as(FAKE_STAFF)),
      request(app).post("/api/invoices/1/cancel").set(as(FAKE_STAFF)),
      request(app).delete("/api/invoices/1").set(as(FAKE_STAFF)),
    ]);
    expect(writes.map((r) => r.status)).toEqual(Array(8).fill(403));
  });

  it("does not let admins delete invoices", async () => {
    const res = await request(app).delete("/api/invoices/1").set(as(FAKE_ADMIN));
    expect(res.status).toBe(403);
    expect(db.invoice.deleteMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/invoices", () => {
  it("reports a sent invoice past its due date as overdue, with days overdue and amounts as numbers", async () => {
    const dueDate = new Date(Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() - 5));
    db.invoice.count.mockResolvedValue(1);
    db.invoice.findMany.mockResolvedValue([
      invoiceRow({ status: "sent", number: "INV-2026-0001", dueDate, amountPaid: D("8.25") }),
    ]);

    const res = await request(app).get("/api/invoices").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({
      number: "INV-2026-0001",
      status: "overdue",
      daysOverdue: 5,
      subtotal: 100,
      taxRate: 8.25,
      tax: 8.25,
      total: 108.25,
      amountPaid: 8.25,
      amountDue: 100,
      company: { id: 1, name: "Northwind" },
      contact: { id: 1, fullName: "Maria Lopez", email: "maria@northwind.test" },
    });
    expect(res.body.data[0].company).not.toHaveProperty("email");
  });

  it("filters overdue on the computed status and issue dates inclusively", async () => {
    db.invoice.count.mockResolvedValue(0);
    db.invoice.findMany.mockResolvedValue([]);

    await request(app).get("/api/invoices?status=overdue&from=2026-01-01&to=2026-01-31&sort=number").set(as(FAKE_STAFF));

    const args = db.invoice.findMany.mock.calls[0][0];
    expect(args.where.AND[1].OR[0]).toEqual({ status: "overdue" });
    expect(args.where.AND[1].OR[1]).toMatchObject({ status: "sent", dueDate: { lt: expect.any(Date) } });
    expect(args.where.AND[4].issueDate.gte.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(args.where.AND[4].issueDate.lte.toISOString()).toBe("2026-01-31T00:00:00.000Z");
    expect(args.orderBy[0]).toEqual({ number: { sort: "desc", nulls: "last" } });
  });
});

describe("GET /api/invoices/:id", () => {
  it("returns lines, payments, history and the company's contact details", async () => {
    db.invoice.findUnique.mockResolvedValue(invoiceRow());

    const res = await request(app).get("/api/invoices/1").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      number: null,
      status: "draft",
      daysOverdue: 0,
      company: { id: 1, name: "Northwind", email: "billing@northwind.test", address: "1 Main St" },
      lines: [{ id: 21, product: null, description: "Consulting", quantity: 2, unitPrice: 50, lineTotal: 100 }],
      payments: [],
      history: [{ fromStatus: null, toStatus: "draft" }],
    });
  });

  it("answers 404 for unknown invoices", async () => {
    db.invoice.findUnique.mockResolvedValue(null);
    expect((await request(app).get("/api/invoices/9").set(as(FAKE_ADMIN))).status).toBe(404);
  });
});

describe("POST /api/invoices", () => {
  beforeEach(() => {
    db.company.findFirst.mockResolvedValue({ id: 1 });
    db.contact.findFirst.mockResolvedValue({ companyId: 1 });
    db.setting.findUnique.mockResolvedValue({ key: "business", value: { taxRate: 8.25, paymentTermsDays: 14 } });
    db.invoice.create.mockResolvedValue({ id: 1 });
    db.invoice.findUnique.mockResolvedValue(invoiceRow());
  });

  it("creates a draft with the tax rate and terms from the settings and product defaults", async () => {
    db.product.findMany.mockResolvedValue([{ id: 5, name: "Laptop", unitPrice: D("1149.99") }]);

    const res = await request(app)
      .post("/api/invoices")
      .set(as(FAKE_ADMIN))
      .send({ companyId: 1, contactId: 1, issueDate: "2026-03-01", lines: [{ productId: 5, quantity: 1.5 }, { description: "Setup", quantity: 1, unitPrice: 45.5 }] });

    expect(res.status).toBe(201);
    const data = db.invoice.create.mock.calls[0][0].data;
    expect(data.issueDate.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(data.dueDate.toISOString()).toBe("2026-03-15T00:00:00.000Z");
    // 1.5 x 1149.99 = 1724.985 -> 1724.99 (half up); + 45.50 = 1770.49; tax 8.25% = 146.07
    expect(data.lines.create[0]).toMatchObject({ productId: 5, description: "Laptop" });
    expect(data.lines.create[0].lineTotal.toString()).toBe("1724.99");
    expect(data.subtotal.toString()).toBe("1770.49");
    expect(data.taxRate.toString()).toBe("8.25");
    expect(data.tax.toString()).toBe("146.07");
    expect(data.total.toString()).toBe("1916.56");
    expect(data.history.create).toEqual({ fromStatus: null, toStatus: "draft", userId: FAKE_ADMIN.id });
    expect(data.number).toBeUndefined();
  });

  it("validates lines and dates", async () => {
    db.product.findMany.mockResolvedValue([]);

    const lines = await request(app).post("/api/invoices").set(as(FAKE_ADMIN)).send({ companyId: 1, lines: [{ quantity: 1 }] });
    const dates = await request(app).post("/api/invoices").set(as(FAKE_ADMIN)).send({ companyId: 1, issueDate: "2026-03-10", dueDate: "2026-03-01" });
    const format = await request(app).post("/api/invoices").set(as(FAKE_ADMIN)).send({ companyId: 1, issueDate: "2026-02-30" });

    expect(lines.status).toBe(422);
    expect(Object.keys(lines.body.errors).sort()).toEqual(["lines.0.description", "lines.0.unitPrice"]);
    expect(dates.status).toBe(422);
    expect(dates.body.errors.dueDate).toEqual(["Due date can't be before the issue date"]);
    expect(format.status).toBe(422);
    expect(db.invoice.create).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/invoices/:id", () => {
  it("recalculates totals when a draft's tax rate changes", async () => {
    db.invoice.findUnique
      .mockResolvedValueOnce({ status: "draft", companyId: 1, contactId: null, orderId: null, issueDate: new Date("2026-03-01"), dueDate: new Date("2026-03-31"), taxRate: D(0), subtotal: D("200.00") })
      .mockResolvedValue(invoiceRow());
    db.invoice.updateMany.mockResolvedValue({ count: 1 });

    const res = await request(app).patch("/api/invoices/1").set(as(FAKE_ADMIN)).send({ taxRate: 10 });

    expect(res.status).toBe(200);
    const call = db.invoice.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: 1, status: "draft" });
    expect(call.data.tax.toString()).toBe("20");
    expect(call.data.total.toString()).toBe("220");
  });

  it("refuses to edit an issued invoice", async () => {
    db.invoice.findUnique.mockResolvedValue({ status: "sent" });

    const res = await request(app).patch("/api/invoices/1").set(as(FAKE_ADMIN)).send({ notes: "x" });

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Only draft invoices can be edited");
  });
});

describe("POST /api/invoices/:id/issue", () => {
  it("assigns the number for the issue date's year and writes history", async () => {
    db.invoice.updateMany.mockResolvedValue({ count: 1 });
    db.invoice.findUniqueOrThrow.mockResolvedValue({ issueDate: new Date("2025-12-31T00:00:00Z"), total: D("108.25"), _count: { lines: 1 } });
    db.$queryRaw.mockResolvedValue([{ last_value: 12 }]);
    db.invoice.findUnique.mockResolvedValue(invoiceRow({ status: "sent", number: "INV-2025-0012" }));

    const res = await request(app).post("/api/invoices/1/issue").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(db.invoice.updateMany.mock.calls[0][0].where).toEqual({ id: 1, status: "draft" });
    expect(db.invoice.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { number: "INV-2025-0012" } });
    expect(db.$queryRaw.mock.calls[0].slice(1)).toEqual(["INV-2025"]);
    expect(db.invoiceStatusHistory.create.mock.calls[0][0].data).toMatchObject({ invoiceId: 1, fromStatus: "draft", toStatus: "sent", userId: FAKE_ADMIN.id });
  });

  it("refuses an empty invoice before taking a number", async () => {
    db.invoice.updateMany.mockResolvedValue({ count: 1 });
    db.invoice.findUniqueOrThrow.mockResolvedValue({ issueDate: new Date(), total: D(0), _count: { lines: 0 } });

    const res = await request(app).post("/api/invoices/1/issue").set(as(FAKE_ADMIN));

    expect(res.status).toBe(422);
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });

  it("refuses an invoice that was already issued", async () => {
    db.invoice.updateMany.mockResolvedValue({ count: 0 });
    db.invoice.findUnique.mockResolvedValue({ status: "sent" });

    const res = await request(app).post("/api/invoices/1/issue").set(as(FAKE_ADMIN));
    expect(res.status).toBe(422);
  });
});

describe("DELETE /api/invoices/:id", () => {
  it("lets super admins delete drafts", async () => {
    db.invoice.deleteMany.mockResolvedValue({ count: 1 });

    const res = await request(app).delete("/api/invoices/1").set(as(FAKE_SUPER_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toBeNull();
    expect(db.invoice.deleteMany).toHaveBeenCalledWith({ where: { id: 1, status: "draft" } });
  });

  it("refuses issued invoices", async () => {
    db.invoice.deleteMany.mockResolvedValue({ count: 0 });
    db.invoice.findUnique.mockResolvedValue({ number: "INV-2026-0001" });

    const res = await request(app).delete("/api/invoices/1").set(as(FAKE_SUPER_ADMIN));

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Issued invoices can't be deleted; cancel them instead");
  });
});

describe("POST /api/orders/:id/invoice", () => {
  const orderLines = [
    { productId: 5, quantity: 2, unitPrice: D("1149.00"), lineTotal: D("2298.00"), product: { name: "Laptop", sku: "LAP-1" } },
  ];

  it("copies the company, contact and lines with the current tax rate", async () => {
    db.setting.findUnique.mockResolvedValue({ key: "business", value: { taxRate: 5, paymentTermsDays: 30 } });
    db.order.updateMany.mockResolvedValue({ count: 1 });
    db.invoice.findFirst.mockResolvedValue(null);
    db.order.findUniqueOrThrow.mockResolvedValue({ companyId: 3, contactId: 4, lines: orderLines });
    db.invoice.create.mockResolvedValue({ id: 2 });
    db.invoice.findUnique.mockResolvedValue(invoiceRow({ id: 2 }));

    const res = await request(app).post("/api/orders/7/invoice").set(as(FAKE_ADMIN));

    expect(res.status).toBe(201);
    const data = db.invoice.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ companyId: 3, contactId: 4, orderId: 7, currency: "USD" });
    expect(data.lines.create[0]).toMatchObject({ productId: 5, description: "Laptop (LAP-1)" });
    expect(data.subtotal.toString()).toBe("2298");
    expect(data.tax.toString()).toBe("114.9");
    expect(data.total.toString()).toBe("2412.9");
  });

  it("answers 409 when the order already has a live invoice", async () => {
    db.order.updateMany.mockResolvedValue({ count: 1 });
    db.invoice.findFirst.mockResolvedValue({ id: 2, number: "INV-2026-0003" });

    const res = await request(app).post("/api/orders/7/invoice").set(as(FAKE_ADMIN));

    expect(res.status).toBe(409);
    expect(db.invoice.create).not.toHaveBeenCalled();
  });

  it("answers 422 for draft or cancelled orders", async () => {
    db.order.updateMany.mockResolvedValue({ count: 0 });
    db.order.findUnique.mockResolvedValue({ status: "draft" });

    const res = await request(app).post("/api/orders/7/invoice").set(as(FAKE_ADMIN));
    expect(res.status).toBe(422);
  });
});
