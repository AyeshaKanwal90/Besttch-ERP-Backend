import request from "supertest";
import { Prisma } from "@prisma/client";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());
jest.mock("../src/services/mail.service", () => ({ sendMail: jest.fn().mockResolvedValue(undefined) }));

import { prisma } from "../src/config/prisma";
import { sendMail } from "../src/services/mail.service";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { invoiceRow, MockPrisma, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const mail = sendMail as jest.Mock;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetErpMocks(db);
  mail.mockClear();
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("POST /api/invoices/:id/send", () => {
  it("issues a draft, then emails the PDF to the billing contact", async () => {
    db.invoice.findUnique
      .mockResolvedValueOnce({ status: "draft", contact: { email: "maria@northwind.test" }, company: { email: "office@northwind.test" } })
      .mockResolvedValue(invoiceRow({ status: "sent", number: "INV-2026-0001" }));
    db.invoice.updateMany.mockResolvedValue({ count: 1 });
    db.invoice.findUniqueOrThrow.mockResolvedValue({ issueDate: new Date("2026-11-20"), total: new Prisma.Decimal(10), _count: { lines: 1 } });

    const res = await request(app).post("/api/invoices/1/send").set(as(FAKE_ADMIN)).send({ message: "Thanks!" });

    expect(res.status).toBe(200);
    expect(db.invoice.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { number: "INV-2026-0001" } });
    expect(db.invoiceStatusHistory.create.mock.calls[0][0].data).toMatchObject({ fromStatus: "draft", toStatus: "sent", note: "Sent to maria@northwind.test" });
    const message = mail.mock.calls[0][0];
    expect(message.to).toBe("maria@northwind.test");
    expect(message.subject).toBe("Invoice INV-2026-0001 from BestTech Solutions LLC");
    expect(message.text).toContain("Thanks!");
    expect(message.attachments[0]).toMatchObject({ filename: "INV-2026-0001.pdf", contentType: "application/pdf" });
    expect(message.attachments[0].content.subarray(0, 4).toString()).toBe("%PDF");
  });

  it("re-sends an issued invoice to the given address and notes it in the history", async () => {
    db.invoice.findUnique
      .mockResolvedValueOnce({ status: "overdue", contact: null, company: { email: "office@northwind.test" } })
      .mockResolvedValue(invoiceRow({ status: "overdue", number: "INV-2026-0001" }));

    const res = await request(app).post("/api/invoices/1/send").set(as(FAKE_ADMIN)).send({ to: "ap@northwind.test" });

    expect(res.status).toBe(200);
    expect(db.invoice.updateMany).not.toHaveBeenCalled();
    expect(mail.mock.calls[0][0].to).toBe("ap@northwind.test");
    expect(db.invoiceStatusHistory.create.mock.calls[0][0].data).toMatchObject({ fromStatus: "overdue", toStatus: "overdue", note: "Re-sent to ap@northwind.test" });
  });

  it("falls back to the company email", async () => {
    db.invoice.findUnique
      .mockResolvedValueOnce({ status: "sent", contact: { email: null }, company: { email: "office@northwind.test" } })
      .mockResolvedValue(invoiceRow({ status: "sent", number: "INV-2026-0001" }));

    await request(app).post("/api/invoices/1/send").set(as(FAKE_ADMIN));

    expect(mail.mock.calls[0][0].to).toBe("office@northwind.test");
  });

  it("refuses when there is nobody to send to, and for paid or cancelled invoices", async () => {
    db.invoice.findUnique.mockResolvedValueOnce({ status: "sent", contact: null, company: { email: null } });
    const nobody = await request(app).post("/api/invoices/1/send").set(as(FAKE_ADMIN));
    db.invoice.findUnique.mockResolvedValueOnce({ status: "paid", contact: null, company: { email: "x@y.test" } });
    const paid = await request(app).post("/api/invoices/1/send").set(as(FAKE_ADMIN));

    expect(nobody.status).toBe(422);
    expect(nobody.body.errors.to).toBeDefined();
    expect(paid.status).toBe(422);
    expect(mail).not.toHaveBeenCalled();
  });

  it("is refused for staff", async () => {
    const res = await request(app).post("/api/invoices/1/send").set(as(FAKE_STAFF));
    expect(res.status).toBe(403);
  });
});
