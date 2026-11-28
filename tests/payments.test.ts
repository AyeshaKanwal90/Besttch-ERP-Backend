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

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

function payable(overrides: Record<string, unknown> = {}) {
  db.invoice.findUnique
    .mockResolvedValueOnce({ id: 1, status: "sent", total: D("108.25"), amountPaid: D("0.00"), ...overrides })
    .mockResolvedValue(invoiceRow({ status: "sent", number: "INV-2026-0001" }));
  db.invoice.updateMany.mockResolvedValue({ count: 1 });
}

describe("payment access", () => {
  it.each([
    ["post", "/api/invoices/1/payments"],
    ["post", "/api/invoices/1/mark-paid"],
    ["post", "/api/invoices/1/cancel"],
  ] as const)("answers 403 to staff and clients on %s %s", async (method, path) => {
    const staff = await request(app)[method](path).set(as(FAKE_STAFF)).send({ amount: 1, method: "cash" });
    const client = await request(app)[method](path).set(as(FAKE_CLIENT)).send({ amount: 1, method: "cash" });
    expect([staff.status, client.status]).toEqual([403, 403]);
  });
});

describe("POST /api/invoices/:id/payments", () => {
  it("records a partial payment and keeps the status", async () => {
    payable();

    const res = await request(app)
      .post("/api/invoices/1/payments")
      .set(as(FAKE_ADMIN))
      .send({ amount: 50, method: "card", paidAt: "2026-11-01", reference: "TX-1" });

    expect(res.status).toBe(201);
    const claim = db.invoice.updateMany.mock.calls[0][0];
    expect(claim.where).toEqual({ id: 1, status: { in: ["sent", "overdue"] }, amountPaid: D("0.00") });
    expect(claim.data.amountPaid.toString()).toBe("50");
    expect(claim.data.status).toBeUndefined();
    expect(db.payment.create.mock.calls[0][0].data).toMatchObject({ invoiceId: 1, method: "card", reference: "TX-1", recordedById: FAKE_ADMIN.id });
    expect(db.invoiceStatusHistory.create).not.toHaveBeenCalled();
  });

  it("marks the invoice paid when the payment reaches the total", async () => {
    payable({ status: "overdue", amountPaid: D("50.00") });

    const res = await request(app).post("/api/invoices/1/payments").set(as(FAKE_ADMIN)).send({ amount: 58.25, method: "cash" });

    expect(res.status).toBe(201);
    const data = db.invoice.updateMany.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: "paid", paidAt: expect.any(Date) });
    expect(db.invoiceStatusHistory.create.mock.calls[0][0].data).toMatchObject({ fromStatus: "overdue", toStatus: "paid" });
  });

  it("refuses an amount above the balance due", async () => {
    payable({ amountPaid: D("100.00") });

    const res = await request(app).post("/api/invoices/1/payments").set(as(FAKE_ADMIN)).send({ amount: 8.26, method: "cash" });

    expect(res.status).toBe(422);
    expect(res.body.errors.amount).toEqual(["Amount is more than the balance due ($8.25)"]);
    expect(db.payment.create).not.toHaveBeenCalled();
  });

  it.each(["draft", "paid", "cancelled"])("refuses payments on %s invoices", async (status) => {
    db.invoice.findUnique.mockResolvedValue({ id: 1, status, total: D(10), amountPaid: D(0) });

    const res = await request(app).post("/api/invoices/1/payments").set(as(FAKE_ADMIN)).send({ amount: 1, method: "cash" });

    expect(res.status).toBe(422);
  });

  it("validates the body", async () => {
    const res = await request(app).post("/api/invoices/1/payments").set(as(FAKE_ADMIN)).send({ amount: 0, method: "barter" });
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.errors).sort()).toEqual(["amount", "method"]);
  });

  it("answers 409 when another payment got in first", async () => {
    payable();
    db.invoice.updateMany.mockResolvedValue({ count: 0 });

    const res = await request(app).post("/api/invoices/1/payments").set(as(FAKE_ADMIN)).send({ amount: 5, method: "cash" });

    expect(res.status).toBe(409);
    expect(db.payment.create).not.toHaveBeenCalled();
  });
});

describe("POST /api/invoices/:id/mark-paid", () => {
  it("pays the remaining balance by bank transfer by default", async () => {
    payable({ amountPaid: D("8.25") });

    const res = await request(app).post("/api/invoices/1/mark-paid").set(as(FAKE_ADMIN)).send({});

    expect(res.status).toBe(200);
    const payment = db.payment.create.mock.calls[0][0].data;
    expect(payment.amount.toString()).toBe("100");
    expect(payment.method).toBe("bank_transfer");
    expect(db.invoice.updateMany.mock.calls[0][0].data.status).toBe("paid");
  });
});

describe("POST /api/invoices/:id/cancel", () => {
  it("cancels an unpaid sent invoice and keeps the reason in the history", async () => {
    db.invoice.findUnique
      .mockResolvedValueOnce({ status: "sent", amountPaid: D(0) })
      .mockResolvedValue(invoiceRow({ status: "cancelled" }));
    db.invoice.updateMany.mockResolvedValue({ count: 1 });

    const res = await request(app).post("/api/invoices/1/cancel").set(as(FAKE_ADMIN)).send({ reason: "Raised in error" });

    expect(res.status).toBe(200);
    expect(db.invoice.updateMany.mock.calls[0][0].where).toEqual({ id: 1, status: "sent", amountPaid: 0 });
    expect(db.invoiceStatusHistory.create.mock.calls[0][0].data).toMatchObject({ fromStatus: "sent", toStatus: "cancelled", note: "Raised in error" });
  });

  it.each([
    [{ status: "sent", amountPaid: D("1.00") }, "Invoices with payments can't be cancelled"],
    [{ status: "paid", amountPaid: D("10.00") }, "Paid invoices can't be cancelled"],
    [{ status: "cancelled", amountPaid: D(0) }, "This invoice is already cancelled"],
  ])("refuses %o", async (row, message) => {
    db.invoice.findUnique.mockResolvedValue(row);

    const res = await request(app).post("/api/invoices/1/cancel").set(as(FAKE_ADMIN));

    expect(res.status).toBe(422);
    expect(res.body.message).toBe(message);
  });
});
