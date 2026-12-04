import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { invoiceRow, MockPrisma, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

const binary = (res: request.Response, done: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => chunks.push(chunk));
  res.on("end", () => done(null, Buffer.concat(chunks)));
};

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("GET /api/invoices/:id/pdf", () => {
  it("returns a PDF named after the invoice number, readable by staff", async () => {
    db.invoice.findUnique.mockResolvedValue(invoiceRow({ status: "sent", number: "INV-2026-0004" }));

    const res = await request(app).get("/api/invoices/1/pdf").set(as(FAKE_STAFF)).buffer(true).parse(binary);

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="INV-2026-0004.pdf"');
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe("%PDF");
  });

  it("names drafts draft-<id>.pdf and exposes the header to the frontend", async () => {
    db.invoice.findUnique.mockResolvedValue(invoiceRow({ id: 9 }));

    const res = await request(app)
      .get("/api/invoices/9/pdf")
      .set(as(FAKE_ADMIN))
      .set("Origin", "http://localhost:5173")
      .buffer(true)
      .parse(binary);

    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toBe('attachment; filename="draft-9.pdf"');
    expect(res.headers["access-control-expose-headers"]).toContain("Content-Disposition");
  });
});

describe("GET /api/invoices/export", () => {
  it("needs exports.financial, which staff don't have", async () => {
    const res = await request(app).get("/api/invoices/export").set(as(FAKE_STAFF));

    expect(res.status).toBe(403);
    expect(db.invoice.findMany).not.toHaveBeenCalled();
  });

  it("exports the filtered invoices as a dated CSV attachment", async () => {
    db.invoice.findMany.mockResolvedValue([
      invoiceRow({ status: "sent", number: "INV-2026-0001", company: { id: 1, name: "Northwind, Inc" } }),
      invoiceRow({ id: 2, company: { id: 2, name: "=HYPERLINK()" } }),
    ]);

    const res = await request(app).get("/api/invoices/export?status=sent&sort=issueDate&direction=asc").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/csv/);
    const today = new Date();
    const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="invoices-${stamp}.csv"`);
    const lines = res.text.trim().split("\r\n");
    expect(lines[0]).toBe("Number,Company,Status,Issue date,Due date,Subtotal,Tax,Total,Paid,Due");
    expect(lines[1]).toBe('INV-2026-0001,"Northwind, Inc",sent,2026-11-20,2099-12-20,100.00,8.25,108.25,0.00,108.25');
    expect(lines[2].startsWith("Draft #2,'=HYPERLINK(),draft")).toBe(true);
    const args = db.invoice.findMany.mock.calls[0][0];
    expect(args.orderBy[0]).toEqual({ issueDate: "asc" });
    expect(args.where.AND[1]).toMatchObject({ status: "sent" });
  });
});
