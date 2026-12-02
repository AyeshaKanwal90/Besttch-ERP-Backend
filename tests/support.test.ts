import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());
jest.mock("../src/services/mail.service", () => ({ sendMail: jest.fn() }));

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { sendMail } from "../src/services/mail.service";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";
import { CLIENT_AUTHOR, STAFF_AUTHOR, ticketRow } from "./helpers/portal";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const mail = sendMail as jest.Mock;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });
const NOW = new Date("2026-11-20T10:00:00.000Z");

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  mail.mockReset().mockResolvedValue(undefined);
});

describe("GET /api/support/tickets", () => {
  it("lists tickets with the Ticket shape, newest message first", async () => {
    db.supportTicket.count.mockResolvedValue(1);
    db.supportTicket.findMany.mockResolvedValue([ticketRow({ messages: [{ author: { role: { name: "client" } } }] })]);

    const res = await request(app).get("/api/support/tickets?status=open&companyId=7&search=REQ&from=2026-11-01&to=2026-11-30").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toEqual({
      id: 1,
      ticketNumber: "REQ-2026-0001",
      subject: "Invoice question",
      status: "open",
      company: { id: 7, name: "Initech" },
      contact: { id: 9, fullName: "Noah Williams" },
      createdBy: { id: 4, name: "Noah Williams", email: "client@clientmail.com" },
      messageCount: 1,
      lastMessageAt: NOW.toISOString(),
      lastMessageFromClient: true,
      closedAt: null,
      closedBy: null,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    });
    const args = db.supportTicket.findMany.mock.calls[0][0];
    expect(args.where.AND).toEqual(
      expect.arrayContaining([
        { status: "open" },
        { companyId: 7 },
        { createdAt: { gte: new Date("2026-11-01"), lt: new Date("2026-12-01") } },
      ])
    );
    expect(args.where.AND[2].OR).toHaveLength(3);
    expect(args.orderBy).toEqual([{ lastMessageAt: "desc" }, { id: "desc" }]);
  });

  it("needs support.view: clients get 403", async () => {
    expect((await request(app).get("/api/support/tickets").set(as(FAKE_CLIENT))).status).toBe(403);
  });

  it("validates the filters", async () => {
    const res = await request(app).get("/api/support/tickets?status=pending&sort=subject").set(as(FAKE_ADMIN));
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.errors)).toEqual(expect.arrayContaining(["status", "sort"]));
  });
});

describe("GET /api/support/tickets/:id", () => {
  it("returns the conversation with full authors and fromClient", async () => {
    db.supportTicket.findFirst.mockResolvedValue(
      ticketRow({
        status: "answered",
        _count: { messages: 2 },
        messages: [
          { id: 1, body: "Question", createdAt: NOW, author: CLIENT_AUTHOR },
          { id: 2, body: "Answer", createdAt: NOW, author: STAFF_AUTHOR },
        ],
      })
    );

    const res = await request(app).get("/api/support/tickets/1").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data.lastMessageFromClient).toBe(false);
    expect(res.body.data.messages[1]).toEqual({
      id: 2,
      body: "Answer",
      author: { id: 3, name: "Diego Fernandez", email: "user3@test.local", role: "staff" },
      fromClient: false,
      createdAt: NOW.toISOString(),
    });
    expect(res.body.data.messages[0].fromClient).toBe(true);
  });

  it("answers 404 for an unknown ticket", async () => {
    db.supportTicket.findFirst.mockResolvedValue(null);
    expect((await request(app).get("/api/support/tickets/9").set(as(FAKE_ADMIN))).status).toBe(404);
  });
});

describe("POST /api/support/tickets/:id/messages", () => {
  it("adds the reply, sets the ticket to answered and emails the client", async () => {
    db.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    db.supportMessage.create.mockResolvedValue({});
    db.supportTicket.findFirst.mockResolvedValue(
      ticketRow({ status: "answered", messages: [{ id: 1, body: "Q", createdAt: NOW, author: CLIENT_AUTHOR }, { id: 2, body: "We sent it again.", createdAt: NOW, author: STAFF_AUTHOR }] })
    );

    const res = await request(app).post("/api/support/tickets/1/messages").set(as(FAKE_STAFF)).send({ body: " We sent it again. " });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("answered");
    expect(db.supportTicket.updateMany).toHaveBeenCalledWith({
      where: { id: 1, status: { not: "closed" } },
      data: { status: "answered", lastMessageAt: expect.any(Date) },
    });
    expect(db.supportMessage.create.mock.calls[0][0].data).toMatchObject({ ticketId: 1, body: "We sent it again.", authorId: FAKE_STAFF.id });
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail.mock.calls[0][0]).toMatchObject({ to: "client@clientmail.com", subject: "Re: [REQ-2026-0001] Invoice question" });
    expect(mail.mock.calls[0][0].text).toContain("/client/support/1");
  });

  it("refuses a reply on a closed ticket", async () => {
    db.supportTicket.updateMany.mockResolvedValue({ count: 0 });
    db.supportTicket.findUnique.mockResolvedValue({ id: 1 });

    const res = await request(app).post("/api/support/tickets/1/messages").set(as(FAKE_ADMIN)).send({ body: "Hello" });

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Reopen the request first");
    expect(db.supportMessage.create).not.toHaveBeenCalled();
    expect(mail).not.toHaveBeenCalled();
  });

  it("still answers 201 when the email fails", async () => {
    db.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    db.supportTicket.findFirst.mockResolvedValue(ticketRow({ status: "answered" }));
    mail.mockRejectedValue(new Error("SMTP down"));
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);

    const res = await request(app).post("/api/support/tickets/1/messages").set(as(FAKE_ADMIN)).send({ body: "Hello" });

    expect(res.status).toBe(201);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("answers 404 for an unknown ticket, 422 for an empty body and 403 for clients", async () => {
    db.supportTicket.updateMany.mockResolvedValue({ count: 0 });
    db.supportTicket.findUnique.mockResolvedValue(null);
    expect((await request(app).post("/api/support/tickets/9/messages").set(as(FAKE_ADMIN)).send({ body: "Hi" })).status).toBe(404);
    expect((await request(app).post("/api/support/tickets/1/messages").set(as(FAKE_ADMIN)).send({ body: "  " })).status).toBe(422);
    expect((await request(app).post("/api/support/tickets/1/messages").set(as(FAKE_CLIENT)).send({ body: "Hi" })).status).toBe(403);
  });
});

describe("close and reopen", () => {
  it("closes with closedAt and closedBy", async () => {
    db.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    db.supportTicket.findFirst.mockResolvedValue(ticketRow({ status: "closed", closedAt: NOW, closedBy: { id: 3, name: "Diego", email: "d@test" } }));

    const res = await request(app).post("/api/support/tickets/1/close").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: "closed", closedBy: { id: 3 } });
    expect(db.supportTicket.updateMany).toHaveBeenCalledWith({
      where: { id: 1, status: { not: "closed" } },
      data: { status: "closed", closedAt: expect.any(Date), closedById: FAKE_STAFF.id },
    });
  });

  it("reopens a closed ticket as open", async () => {
    db.supportTicket.updateMany.mockResolvedValue({ count: 1 });
    db.supportTicket.findFirst.mockResolvedValue(ticketRow({ status: "open" }));

    const res = await request(app).post("/api/support/tickets/1/reopen").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(db.supportTicket.updateMany).toHaveBeenCalledWith({
      where: { id: 1, status: "closed" },
      data: { status: "open", closedAt: null, closedById: null },
    });
  });

  it("needs support.reply", async () => {
    expect((await request(app).post("/api/support/tickets/1/close").set(as(FAKE_CLIENT))).status).toBe(403);
    expect((await request(app).post("/api/support/tickets/1/reopen").set(as(FAKE_CLIENT))).status).toBe(403);
  });
});
