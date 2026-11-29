import request from "supertest";
import { Prisma } from "@prisma/client";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { invoiceRow, MockPrisma, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });
const D = (value: string | number) => new Prisma.Decimal(value);

const past = new Date("2000-01-01T00:00:00Z");
const future = new Date("2099-01-01T00:00:00Z");
const northwind = { id: 1, name: "Northwind" };
const globex = { id: 2, name: "Globex" };

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("GET /api/accounts/overview", () => {
  it("totals invoiced, paid, outstanding and overdue, with balances and 12 months of payments", async () => {
    db.invoice.findMany
      .mockResolvedValueOnce([
        { companyId: 1, company: northwind, status: "sent", dueDate: past, total: D("100.00"), amountPaid: D("40.00") },
        { companyId: 1, company: northwind, status: "paid", dueDate: past, total: D("50.10"), amountPaid: D("50.10") },
        { companyId: 2, company: globex, status: "sent", dueDate: future, total: D("200.20"), amountPaid: D(0) },
      ])
      .mockResolvedValueOnce([invoiceRow({ status: "sent", number: "INV-2026-0001", dueDate: past })]);
    db.invoice.count.mockResolvedValue(3);
    const now = new Date();
    db.payment.findMany
      .mockResolvedValueOnce([
        { amount: D("40.00"), invoice: { companyId: 1, company: northwind } },
        { amount: D("50.10"), invoice: { companyId: 1, company: northwind } },
      ])
      .mockResolvedValueOnce([
        { amount: D("40.00"), paidAt: now },
        { amount: D("50.10"), paidAt: now },
      ]);

    const res = await request(app).get("/api/accounts/overview").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data.currency).toBe("USD");
    expect(res.body.data.totals).toEqual({
      invoiced: 350.3,
      paid: 90.1,
      outstanding: 260.2,
      overdue: 60,
      draftCount: 3,
      openCount: 2,
      overdueCount: 1,
    });
    expect(res.body.data.overdueInvoices[0]).toMatchObject({ number: "INV-2026-0001", status: "overdue" });
    expect(res.body.data.balances).toEqual([
      { company: globex, invoiced: 200.2, paid: 0, outstanding: 200.2, overdue: 0, invoiceCount: 1 },
      { company: northwind, invoiced: 150.1, paid: 90.1, outstanding: 60, overdue: 60, invoiceCount: 2 },
    ]);
    const months = res.body.data.paymentsByMonth;
    expect(months).toHaveLength(12);
    const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    expect(months[11]).toEqual({ month: thisMonth, amount: 90.1, count: 2 });
    expect(months[0]).toMatchObject({ amount: 0, count: 0 });
    expect(db.invoice.findMany.mock.calls[0][0].where.AND[0]).toEqual({ status: { notIn: ["draft", "cancelled"] } });
  });

  it("uses the from/to window for invoices, payments and months", async () => {
    db.invoice.findMany.mockResolvedValue([]);
    db.invoice.count.mockResolvedValue(0);
    db.payment.findMany.mockResolvedValue([]);

    const res = await request(app).get("/api/accounts/overview?from=2026-01-15&to=2026-03-10").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data.paymentsByMonth.map((m: { month: string }) => m.month)).toEqual(["2026-01", "2026-02", "2026-03"]);
    const issue = db.invoice.findMany.mock.calls[0][0].where.AND[1].issueDate;
    expect(issue.gte.toISOString()).toBe("2026-01-15T00:00:00.000Z");
    expect(issue.lte.toISOString()).toBe("2026-03-10T00:00:00.000Z");
    const paid = db.payment.findMany.mock.calls[0][0].where.paidAt;
    expect(paid.gte).toEqual(new Date(2026, 0, 15));
    expect(paid.lt).toEqual(new Date(2026, 2, 11));
  });

  it("is for accounts.view only", async () => {
    const staff = await request(app).get("/api/accounts/overview").set(as(FAKE_STAFF));
    const client = await request(app).get("/api/accounts/overview").set(as(FAKE_CLIENT));
    expect([staff.status, client.status]).toEqual([403, 403]);
  });
});

describe("GET /api/accounts/companies/:id", () => {
  it("returns the company's figures and order count", async () => {
    db.company.findUnique.mockResolvedValue(northwind);
    db.invoice.findMany.mockResolvedValue([
      { companyId: 1, status: "overdue", dueDate: past, total: D("100.00"), amountPaid: D("25.00") },
    ]);
    db.payment.aggregate.mockResolvedValue({ _sum: { amount: D("25.00") } });
    db.order.count.mockResolvedValue(4);

    const res = await request(app).get("/api/accounts/companies/1").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ company: northwind, invoiced: 100, paid: 25, outstanding: 75, overdue: 75, invoiceCount: 1, orderCount: 4 });
  });

  it("answers 404 for unknown companies and 403 to staff", async () => {
    db.company.findUnique.mockResolvedValue(null);
    expect((await request(app).get("/api/accounts/companies/9").set(as(FAKE_ADMIN))).status).toBe(404);
    expect((await request(app).get("/api/accounts/companies/9").set(as(FAKE_STAFF))).status).toBe(403);
  });
});
