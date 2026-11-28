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
