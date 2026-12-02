import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { Prisma } from "@prisma/client";
import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { invoiceRow, MockPrisma, resetErpMocks } from "./helpers/erp";
import { keys, linkedContact, PORTAL_COMPANY_ID, useClientPermissionsWithout } from "./helpers/portal";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });
const D = (value: string) => new Prisma.Decimal(value);
const SCOPE = { companyId: PORTAL_COMPANY_ID, status: { not: "draft" } };

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.contact.findFirst.mockResolvedValue(linkedContact());
});

describe("portal access", () => {
  it.each([FAKE_SUPER_ADMIN, FAKE_ADMIN, FAKE_STAFF])("refuses non-client users ($roleName)", async (user) => {
    const res = await request(app).get("/api/portal/invoices").set(as(user));
    expect(res.status).toBe(403);
    expect(res.body.message).toBe("The client portal is for client accounts");
    expect(db.invoice.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ["no linked contact", null],
    ["a contact without a company", linkedContact({ companyId: null, company: null })],
    ["an archived company", linkedContact({ company: { deletedAt: new Date() } })],
  ])("answers 403 PORTAL_NOT_LINKED for %s", async (_label, contact) => {
    db.contact.findFirst.mockResolvedValue(contact);

    const res = await request(app).get("/api/portal/invoices/1").set(as(FAKE_CLIENT));

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      message: "Your account isn't linked to a company yet. Please contact us.",
      errors: { portal: ["PORTAL_NOT_LINKED"] },
    });
    expect(db.contact.findFirst.mock.calls[0][0].where).toEqual({ userId: FAKE_CLIENT.id, deletedAt: null });
  });

  it("answers 401 without a session", async () => {
    expect((await request(app).get("/api/portal/invoices")).status).toBe(401);
  });
});

describe("GET /api/portal/invoices", () => {
  it("lists the company's issued invoices in the portal shape", async () => {
    db.invoice.count.mockResolvedValue(1);
    db.invoice.findMany.mockResolvedValue([
      invoiceRow({ number: "INV-2026-0003", status: "sent", dueDate: new Date("2000-01-01T00:00:00.000Z"), amountPaid: D("8.25"), order: { id: 5, orderNumber: "ORD-2026-0005" } }),
    ]);

    const res = await request(app).get("/api/portal/invoices?status=overdue&from=2026-01-01&to=2026-12-31").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(keys(res.body.data[0])).toEqual(
      ["amountDue", "amountPaid", "currency", "daysOverdue", "dueDate", "id", "issueDate", "number", "order", "status", "total"].sort()
    );
    expect(res.body.data[0]).toMatchObject({ status: "overdue", total: 108.25, amountPaid: 8.25, amountDue: 100, order: { id: 5, orderNumber: "ORD-2026-0005" } });
    expect(res.body.data[0].daysOverdue).toBeGreaterThan(0);
    const where = db.invoice.findMany.mock.calls[0][0].where;
    expect(where.AND[0]).toEqual(SCOPE);
    expect(where.AND[2]).toEqual({ issueDate: { gte: new Date("2026-01-01T00:00:00.000Z"), lte: new Date("2026-12-31T00:00:00.000Z") } });
    expect(db.invoice.findMany.mock.calls[0][0].orderBy).toEqual([{ issueDate: "desc" }, { id: "desc" }]);
  });

  it("does not accept draft as a status filter", async () => {
    const res = await request(app).get("/api/portal/invoices?status=draft").set(as(FAKE_CLIENT));
    expect(res.status).toBe(422);
    expect(res.body.errors.status).toBeDefined();
  });

  it("needs invoices.view.own", async () => {
    useClientPermissionsWithout(db.rolePermission.findMany, "invoices.view.own");
    expect((await request(app).get("/api/portal/invoices").set(as(FAKE_CLIENT))).status).toBe(403);
  });
});

describe("GET /api/portal/invoices/:id", () => {
  it("returns lines and payments without internal fields", async () => {
    db.invoice.findFirst.mockResolvedValue(
      invoiceRow({
        number: "INV-2026-0003",
        status: "paid",
        payments: [{ amount: D("108.25"), method: "card", paidAt: new Date("2026-11-21T10:00:00.000Z"), reference: "CARD-1" }],
        lines: [{ description: "Consulting", quantity: D("2.00"), unitPrice: D("50.00"), lineTotal: D("100.00") }],
      })
    );

    const res = await request(app).get("/api/portal/invoices/1").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ subtotal: 100, taxRate: 8.25, tax: 8.25, notes: null });
    expect(res.body.data.lines).toEqual([{ description: "Consulting", quantity: 2, unitPrice: 50, lineTotal: 100 }]);
    expect(res.body.data.payments).toEqual([{ amount: 108.25, method: "card", paidAt: "2026-11-21T10:00:00.000Z", reference: "CARD-1" }]);
    for (const hidden of ["history", "createdBy", "company", "contact", "sentAt"]) expect(res.body.data).not.toHaveProperty(hidden);
    expect(db.invoice.findFirst.mock.calls[0][0].where).toEqual({ AND: [SCOPE, { id: 1 }] });
  });

  it("answers 404 for drafts, other companies and unknown ids alike", async () => {
    db.invoice.findFirst.mockResolvedValue(null);
    const res = await request(app).get("/api/portal/invoices/42").set(as(FAKE_CLIENT));
    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Invoice not found");
  });
});

describe("GET /api/portal/invoices/:id/pdf", () => {
  it("returns the invoice PDF", async () => {
    db.invoice.findFirst.mockResolvedValue({ id: 1 });
    db.invoice.findUnique.mockResolvedValue(invoiceRow({ number: "INV-2026-0003", status: "sent" }));

    const res = await request(app).get("/api/portal/invoices/1/pdf").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="INV-2026-0003.pdf"');
    expect(db.invoice.findFirst.mock.calls[0][0].where).toEqual({ AND: [SCOPE, { id: 1 }] });
  });

  it("answers 404 outside the company", async () => {
    db.invoice.findFirst.mockResolvedValue(null);
    expect((await request(app).get("/api/portal/invoices/2/pdf").set(as(FAKE_CLIENT))).status).toBe(404);
    expect(db.invoice.findUnique).not.toHaveBeenCalled();
  });

  it("answers 403 when invoices.download.own is revoked, while the invoice stays readable", async () => {
    useClientPermissionsWithout(db.rolePermission.findMany, "invoices.download.own");
    db.invoice.findFirst.mockResolvedValue(invoiceRow({ number: "INV-2026-0003", status: "sent" }));

    expect((await request(app).get("/api/portal/invoices/1/pdf").set(as(FAKE_CLIENT))).status).toBe(403);
    expect((await request(app).get("/api/portal/invoices/1").set(as(FAKE_CLIENT))).status).toBe(200);
  });
});
