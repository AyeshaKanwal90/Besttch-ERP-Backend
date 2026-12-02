import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());
jest.mock("../src/services/mail.service", () => ({ sendMail: jest.fn() }));

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { sendMail } from "../src/services/mail.service";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";
import { CLIENT_AUTHOR, linkedContact, PORTAL_COMPANY_ID, STAFF_AUTHOR, ticketRow, useClientPermissionsWithout } from "./helpers/portal";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const mail = sendMail as jest.Mock;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });
const NOW = new Date("2026-11-20T10:00:00.000Z");
const SCOPE = { companyId: PORTAL_COMPANY_ID };

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  mail.mockReset().mockResolvedValue(undefined);
  db.contact.findFirst.mockResolvedValue(linkedContact());
  // Business settings with a companyEmail: the support inbox.
  db.setting.findUnique.mockResolvedValue({ value: { companyEmail: "support@besttech.test" } });
});

describe("GET /api/portal/tickets", () => {
  it("lists the company's requests without closedBy", async () => {
    db.supportTicket.count.mockResolvedValue(1);
    db.supportTicket.findMany.mockResolvedValue([ticketRow({ messages: [{ author: { role: { name: "staff" } } }] })]);

    const res = await request(app).get("/api/portal/tickets?status=answered").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ ticketNumber: "REQ-2026-0001", lastMessageFromClient: false, contact: { id: 9, fullName: "Noah Williams" } });
    expect(res.body.data[0]).not.toHaveProperty("closedBy");
    const args = db.supportTicket.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ AND: [SCOPE, { status: "answered" }] });
    expect(args.orderBy).toEqual([{ lastMessageAt: "desc" }, { id: "desc" }]);
  });

  it("needs support.create.own and a client account", async () => {
    expect((await request(app).get("/api/portal/tickets").set(as(FAKE_STAFF))).status).toBe(403);
    useClientPermissionsWithout(db.rolePermission.findMany, "support.create.own");
    expect((await request(app).get("/api/portal/tickets").set(as(FAKE_CLIENT))).status).toBe(403);
  });
});

describe("POST /api/portal/tickets", () => {
  it("opens a numbered request for the company and emails the support inbox", async () => {
    db.$queryRaw.mockResolvedValue([{ last_value: 4 }]);
    db.supportTicket.create.mockResolvedValue({ id: 1 });
    db.supportTicket.findFirst.mockResolvedValue(ticketRow({ ticketNumber: "REQ-2026-0004" }));

    const res = await request(app)
      .post("/api/portal/tickets")
      .set(as(FAKE_CLIENT))
      .send({ subject: " Invoice question ", message: "Why is INV-2026-0003 overdue?", companyId: 99 });

    expect(res.status).toBe(201);
    expect(res.body.data.messages[0]).toMatchObject({ fromClient: true, author: { id: 4, role: "client" } });
    const data = db.supportTicket.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      ticketNumber: `REQ-${new Date().getFullYear()}-0004`,
      subject: "Invoice question",
      status: "open",
      companyId: PORTAL_COMPANY_ID,
      contactId: 9,
      createdById: FAKE_CLIENT.id,
      messages: { create: { body: "Why is INV-2026-0003 overdue?", authorId: FAKE_CLIENT.id } },
    });
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail.mock.calls[0][0]).toMatchObject({ to: "support@besttech.test", subject: "[REQ-2026-0004] Invoice question" });
    expect(mail.mock.calls[0][0].text).toContain("/dashboard/support/1");
  });

  it("skips the email with a log line when there is no support inbox", async () => {
    db.setting.findUnique.mockResolvedValue(null);
    db.supportTicket.create.mockResolvedValue({ id: 1 });
    db.supportTicket.findFirst.mockResolvedValue(ticketRow());
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);

    const res = await request(app).post("/api/portal/tickets").set(as(FAKE_CLIENT)).send({ subject: "Hi", message: "Hello" });

    expect(res.status).toBe(201);
    expect(mail).not.toHaveBeenCalled();
    expect(log.mock.calls.some(([line]) => String(line).includes("skipped"))).toBe(true);
    log.mockRestore();
  });

  it("validates subject and message", async () => {
    const res = await request(app).post("/api/portal/tickets").set(as(FAKE_CLIENT)).send({ subject: "x".repeat(151), message: "" });
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.errors)).toEqual(expect.arrayContaining(["subject", "message"]));
  });
});

describe("GET /api/portal/tickets/:id", () => {
  it("shows staff authors as id and name only", async () => {
    db.supportTicket.findFirst.mockResolvedValue(
      ticketRow({
        status: "answered",
        closedBy: { id: 3, name: "Diego", email: "d@test" },
        messages: [
          { id: 1, body: "Q", createdAt: NOW, author: CLIENT_AUTHOR },
          { id: 2, body: "A", createdAt: NOW, author: STAFF_AUTHOR },
        ],
      })
    );

    const res = await request(app).get("/api/portal/tickets/1").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(res.body.data.messages[1]).toEqual({ id: 2, body: "A", author: { id: 3, name: "Diego Fernandez" }, fromClient: false, createdAt: NOW.toISOString() });
    expect(res.body.data).not.toHaveProperty("closedBy");
    expect(db.supportTicket.findFirst.mock.calls[0][0].where).toEqual({ AND: [SCOPE, { id: 1 }] });
  });

  it("answers 404 for another company's request", async () => {
    db.supportTicket.findFirst.mockResolvedValue(null);
    expect((await request(app).get("/api/portal/tickets/5").set(as(FAKE_CLIENT))).status).toBe(404);
  });
});

describe("POST /api/portal/tickets/:id/messages", () => {
  it("reopens the request and emails the support inbox", async () => {
    db.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    db.supportTicket.findFirst.mockResolvedValue(ticketRow());

    const res = await request(app).post("/api/portal/tickets/1/messages").set(as(FAKE_CLIENT)).send({ body: "Any news?" });

    expect(res.status).toBe(201);
    expect(db.supportTicket.updateMany).toHaveBeenCalledWith({
      where: { AND: [SCOPE, { id: 1, status: { not: "closed" } }] },
      data: { status: "open", lastMessageAt: expect.any(Date) },
    });
    expect(db.supportMessage.create.mock.calls[0][0].data).toMatchObject({ ticketId: 1, body: "Any news?", authorId: FAKE_CLIENT.id });
    expect(mail.mock.calls[0][0]).toMatchObject({ to: "support@besttech.test", subject: "[REQ-2026-0001] Invoice question" });
  });

  it("refuses a reply to a closed request", async () => {
    db.supportTicket.updateMany.mockResolvedValue({ count: 0 });
    db.supportTicket.findFirst.mockResolvedValue({ id: 1 });

    const res = await request(app).post("/api/portal/tickets/1/messages").set(as(FAKE_CLIENT)).send({ body: "Hello?" });

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("This request is closed. Please open a new one.");
    expect(db.supportMessage.create).not.toHaveBeenCalled();
  });

  it("answers 404 for another company's request", async () => {
    db.supportTicket.updateMany.mockResolvedValue({ count: 0 });
    db.supportTicket.findFirst.mockResolvedValue(null);
    expect((await request(app).post("/api/portal/tickets/5/messages").set(as(FAKE_CLIENT)).send({ body: "Hi" })).status).toBe(404);
    expect(mail).not.toHaveBeenCalled();
  });
});

describe("GET /api/portal/dashboard", () => {
  it("returns every block for a client with the default permissions", async () => {
    db.company.findUniqueOrThrow.mockResolvedValue({ id: PORTAL_COMPANY_ID, name: "Initech" });
    db.invoice.findMany.mockResolvedValue([]);
    db.shipment.findMany.mockResolvedValue([]);
    db.order.findMany.mockResolvedValue([]);
    db.supportTicket.count.mockResolvedValue(2);
    db.supportTicket.findMany.mockResolvedValue([ticketRow()]);

    const res = await request(app).get("/api/portal/dashboard").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      company: { id: PORTAL_COMPANY_ID, name: "Initech" },
      currency: "USD",
      balance: { outstanding: 0, overdue: 0, overdueCount: 0 },
      recentInvoices: [],
      activeShipments: [],
      recentOrders: [],
      openRequests: { count: 2 },
    });
    expect(db.company.findUniqueOrThrow.mock.calls[0][0].where).toEqual({ id: PORTAL_COMPANY_ID });
    expect(db.supportTicket.count.mock.calls[0][0].where).toEqual({ AND: [SCOPE, { status: { not: "closed" } }] });
  });

  it("nulls the blocks the client's role can't see", async () => {
    useClientPermissionsWithout(db.rolePermission.findMany, "accounts.view.own", "orders.view.own", "support.create.own");
    db.company.findUniqueOrThrow.mockResolvedValue({ id: PORTAL_COMPANY_ID, name: "Initech" });
    db.invoice.findMany.mockResolvedValue([]);
    db.shipment.findMany.mockResolvedValue([]);

    const res = await request(app).get("/api/portal/dashboard").set(as(FAKE_CLIENT));

    expect(res.body.data).toMatchObject({ balance: null, recentOrders: null, openRequests: null, recentInvoices: [] });
  });
});
