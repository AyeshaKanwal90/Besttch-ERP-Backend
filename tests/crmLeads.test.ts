import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/crm").crmPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { resetRateLimits } from "../src/middleware/rateLimit";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { contactRow, dealRow, leadRow, MockPrisma, resetCrmMocks } from "./helpers/crm";

const app = createApp();
const db = prisma as unknown as MockPrisma;

const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(async () => {
  resetCrmMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  await resetRateLimits();
});

describe("POST /api/crm/leads/public", () => {
  it("stores a website lead without a login", async () => {
    db.lead.create.mockResolvedValue({ id: 12 });

    const res = await request(app)
      .post("/api/crm/leads/public")
      .send({ name: "Sam Carter", email: "sam@acme.test", service: "Website", source: "referral", status: "won" });

    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({ id: 12 });
    expect(db.lead.create.mock.calls[0][0].data).toEqual({
      name: "Sam Carter",
      email: "sam@acme.test",
      service: "Website",
      source: "website",
      status: "new",
    });
  });

  it("answers 201 to bots that fill in the honeypot but stores nothing", async () => {
    const res = await request(app)
      .post("/api/crm/leads/public")
      .send({ name: "Bot", email: "bot@spam.test", website: "http://spam.test" });

    expect(res.status).toBe(201);
    expect(db.lead.create).not.toHaveBeenCalled();
  });

  it("validates name and email", async () => {
    const res = await request(app).post("/api/crm/leads/public").send({ email: "nope" });

    expect(res.status).toBe(422);
    expect(Object.keys(res.body.errors).sort()).toEqual(["email", "name"]);
  });

  it("is rate limited per connection", async () => {
    db.lead.create.mockResolvedValue({ id: 1 });
    for (let i = 0; i < 10; i++) {
      await request(app).post("/api/crm/leads/public").send({ name: "Sam", email: "sam@acme.test" });
    }

    const res = await request(app).post("/api/crm/leads/public").send({ name: "Sam", email: "sam@acme.test" });

    expect(res.status).toBe(429);
  });
});

describe("lead access", () => {
  it.each([
    ["get", "/api/crm/leads"],
    ["post", "/api/crm/leads"],
    ["get", "/api/crm/leads/1"],
    ["patch", "/api/crm/leads/1"],
    ["delete", "/api/crm/leads/1"],
    ["post", "/api/crm/leads/1/restore"],
  ] as const)("answers 403 to clients on %s %s", async (method, path) => {
    const res = await request(app)[method](path).set(as(FAKE_CLIENT)).send({});
    expect(res.status).toBe(403);
  });

  it("does not let staff create, archive or restore leads", async () => {
    const create = await request(app).post("/api/crm/leads").set(as(FAKE_STAFF)).send({ name: "Sam" });
    const remove = await request(app).delete("/api/crm/leads/1").set(as(FAKE_STAFF));
    const restore = await request(app).post("/api/crm/leads/1/restore").set(as(FAKE_STAFF));

    expect([create.status, remove.status, restore.status]).toEqual([403, 403, 403]);
  });
});

describe("GET /api/crm/leads", () => {
  it("lists leads with their refs", async () => {
    db.lead.count.mockResolvedValue(1);
    db.lead.findMany.mockResolvedValue([
      leadRow({
        convertedAt: new Date(),
        convertedContact: { id: 5, firstName: "Sam", lastName: "Carter", deletedAt: null },
        convertedDeal: { id: 6, title: "Acme - Website", deletedAt: null },
      }),
    ]);

    const res = await request(app).get("/api/crm/leads").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({
      name: "Sam Carter",
      assignedTo: { id: 3 },
      convertedContact: { id: 5, fullName: "Sam Carter" },
      convertedDeal: { id: 6, title: "Acme - Website" },
    });
    expect(res.body.data[0].assignedToId).toBeUndefined();
  });

  it("applies the filters", async () => {
    db.lead.count.mockResolvedValue(0);
    db.lead.findMany.mockResolvedValue([]);

    const res = await request(app)
      .get("/api/crm/leads?status=new&source=website&assignedToId=unassigned&from=2026-11-01&to=2026-11-30&converted=false&search=acme")
      .set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    const and = db.lead.findMany.mock.calls[0][0].where.AND;
    expect(and).toEqual(
      expect.arrayContaining([
        { status: "new" },
        { source: "website" },
        { assignedToId: null },
        { createdAt: { gte: new Date("2026-11-01"), lt: new Date("2026-12-01") } },
        { convertedAt: null },
      ])
    );
  });

  it("limits staff to their assigned leads", async () => {
    db.lead.count.mockResolvedValue(0);
    db.lead.findMany.mockResolvedValue([]);

    await request(app).get("/api/crm/leads").set(as(FAKE_STAFF));

    expect(db.lead.findMany.mock.calls[0][0].where.AND[0]).toEqual({ deletedAt: null, assignedToId: FAKE_STAFF.id });
  });

  it("rejects an invalid date filter", async () => {
    const res = await request(app).get("/api/crm/leads?from=someday").set(as(FAKE_ADMIN));
    expect(res.status).toBe(422);
  });

  it("lists archived leads for admins", async () => {
    db.lead.count.mockResolvedValue(0);
    db.lead.findMany.mockResolvedValue([]);

    const admin = await request(app).get("/api/crm/leads?archived=true").set(as(FAKE_ADMIN));
    const staff = await request(app).get("/api/crm/leads?archived=true").set(as(FAKE_STAFF));

    expect(admin.status).toBe(200);
    expect(db.lead.findMany.mock.calls[0][0].where.AND[0]).toEqual({ deletedAt: { not: null } });
    expect(staff.status).toBe(403);
  });
});

describe("POST /api/crm/leads", () => {
  it("creates a lead", async () => {
    db.user.findFirst.mockResolvedValue({ id: 3 });
    db.lead.create.mockResolvedValue(leadRow({ source: "referral" }));

    const res = await request(app)
      .post("/api/crm/leads")
      .set(as(FAKE_ADMIN))
      .send({ name: "Sam Carter", source: "referral", assignedToId: 3 });

    expect(res.status).toBe(201);
    expect(res.body.data.source).toBe("referral");
  });

  it("needs a lost reason for a lost lead", async () => {
    const res = await request(app).post("/api/crm/leads").set(as(FAKE_ADMIN)).send({ name: "Sam", status: "lost" });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("lostReason");
  });
});

describe("GET /api/crm/leads/:id", () => {
  it("answers 404 outside the caller's scope", async () => {
    db.lead.findFirst.mockResolvedValue(null);

    const res = await request(app).get("/api/crm/leads/4").set(as(FAKE_STAFF));

    expect(res.status).toBe(404);
    expect(db.lead.findFirst.mock.calls[0][0].where.AND[1]).toEqual({ deletedAt: null, assignedToId: FAKE_STAFF.id });
  });

  it("returns the lead", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow());

    const res = await request(app).get("/api/crm/leads/1").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(1);
  });
});

describe("PATCH /api/crm/leads/:id", () => {
  it("changes the status and logs a status_change activity", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow());
    db.lead.update.mockResolvedValue(leadRow({ status: "contacted" }));
    db.activity.create.mockResolvedValue({});

    const res = await request(app).patch("/api/crm/leads/1").set(as(FAKE_STAFF)).send({ status: "contacted" });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("contacted");
    expect(db.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        leadId: 1,
        type: "status_change",
        userId: FAKE_STAFF.id,
        meta: { from: "new", to: "contacted" },
      }),
    });
  });

  it("writes no activity when the status stays the same", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow());
    db.lead.update.mockResolvedValue(leadRow({ notes: "Call Friday" }));

    const res = await request(app).patch("/api/crm/leads/1").set(as(FAKE_STAFF)).send({ notes: "Call Friday" });

    expect(res.status).toBe(200);
    expect(db.activity.create).not.toHaveBeenCalled();
  });

  it("needs a lost reason to mark a lead lost", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow());

    const res = await request(app).patch("/api/crm/leads/1").set(as(FAKE_STAFF)).send({ status: "lost" });

    expect(res.status).toBe(422);
    expect(db.lead.update).not.toHaveBeenCalled();
  });

  it("clears the lost reason when a lead leaves lost", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow({ status: "lost", lostReason: "Budget" }));
    db.lead.update.mockResolvedValue(leadRow({ status: "contacted" }));
    db.activity.create.mockResolvedValue({});

    await request(app).patch("/api/crm/leads/1").set(as(FAKE_ADMIN)).send({ status: "contacted" });

    expect(db.lead.update.mock.calls[0][0].data).toEqual({ status: "contacted", lostReason: null });
  });

  it("refuses staff changes to other fields", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow());

    const res = await request(app).patch("/api/crm/leads/1").set(as(FAKE_STAFF)).send({ assignedToId: 3 });

    expect(res.status).toBe(403);
  });

  it("refuses staff changes to a lead not assigned to them", async () => {
    // Visible (e.g. through a custom role with crm.leads.view) but not theirs.
    db.lead.findFirst.mockResolvedValue(leadRow({ assignedToId: 9 }));

    const res = await request(app).patch("/api/crm/leads/1").set(as(FAKE_STAFF)).send({ status: "contacted" });

    expect(res.status).toBe(403);
  });

  it("lets admins reassign a lead", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow());
    db.user.findFirst.mockResolvedValue({ id: 5 });
    db.lead.update.mockResolvedValue(leadRow({ assignedTo: { id: 5, name: "Priya", email: "p@b.com" } }));

    const res = await request(app).patch("/api/crm/leads/1").set(as(FAKE_ADMIN)).send({ assignedToId: 5 });

    expect(res.status).toBe(200);
    expect(res.body.data.assignedTo.id).toBe(5);
  });
});

describe("archiving leads", () => {
  it("archives a lead", async () => {
    db.lead.findFirst.mockResolvedValue({ id: 1 });
    db.lead.update.mockResolvedValue({});

    const res = await request(app).delete("/api/crm/leads/1").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(db.lead.update.mock.calls[0][0].data.deletedAt).toBeInstanceOf(Date);
  });

  it("keeps permanent delete for super admins", async () => {
    db.lead.findFirst.mockResolvedValue({ id: 1 });
    db.lead.delete.mockResolvedValue({});

    const admin = await request(app).delete("/api/crm/leads/1?permanent=true").set(as(FAKE_ADMIN));
    const superAdmin = await request(app).delete("/api/crm/leads/1?permanent=true").set(as(FAKE_SUPER_ADMIN));

    expect(admin.status).toBe(403);
    expect(superAdmin.status).toBe(200);
    expect(db.lead.delete).toHaveBeenCalledTimes(1);
  });

  it("restores an archived lead", async () => {
    db.lead.findFirst.mockResolvedValue({ id: 1 });
    db.lead.update.mockResolvedValue(leadRow());

    const res = await request(app).post("/api/crm/leads/1/restore").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(db.lead.update.mock.calls[0][0].data).toEqual({ deletedAt: null });
  });
});

describe("POST /api/crm/leads/:id/convert", () => {
  function convertsTo(contactId: number, dealId: number | null) {
    db.lead.updateMany.mockResolvedValue({ count: 1 });
    db.contact.create.mockResolvedValue({ id: contactId });
    db.deal.updateMany.mockResolvedValue({ count: 0 });
    db.deal.create.mockResolvedValue({ id: dealId });
    db.lead.update.mockResolvedValue({});
    db.activity.create.mockResolvedValue({});
    db.lead.findUniqueOrThrow.mockResolvedValue(leadRow({ status: "qualified", convertedAt: new Date() }));
    db.contact.findUniqueOrThrow.mockResolvedValue(contactRow({ id: contactId, firstName: "Sam", lastName: "Carter" }));
    db.deal.findUniqueOrThrow.mockResolvedValue(dealRow({ id: dealId ?? 0 }));
  }

  it("creates the contact, reuses the company by name and creates a qualified deal", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow());
    db.company.findFirst.mockResolvedValue({ id: 4, name: "ACME" });
    convertsTo(10, 20);

    const res = await request(app).post("/api/crm/leads/1/convert").set(as(FAKE_STAFF)).send({ dealValue: 1200 });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      lead: { status: "qualified" },
      contact: { id: 10, fullName: "Sam Carter" },
      company: { id: 4, name: "ACME" },
      deal: { id: 20 },
    });
    expect(db.lead.updateMany.mock.calls[0][0]).toEqual({
      where: { id: 1, convertedAt: null, deletedAt: null, status: { not: "lost" } },
      data: { convertedAt: expect.any(Date), status: "qualified" },
    });
    expect(db.company.findFirst.mock.calls[0][0].where).toEqual({
      name: { equals: "Acme", mode: "insensitive" },
      deletedAt: null,
    });
    expect(db.company.create).not.toHaveBeenCalled();
    expect(db.contact.create.mock.calls[0][0].data).toEqual({
      firstName: "Sam",
      lastName: "Carter",
      email: "sam@acme.test",
      phone: null,
      companyId: 4,
      ownerId: 3,
    });
    expect(db.deal.create.mock.calls[0][0].data).toMatchObject({
      title: "Acme - Website",
      value: 1200,
      stage: "qualified",
      position: 0,
      companyId: 4,
      contactId: 10,
      leadId: 1,
      assignedToId: 3,
    });
    expect(db.lead.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { convertedContactId: 10, convertedDealId: 20 } });
    expect(db.activity.create.mock.calls[0][0].data.meta).toEqual({ from: "new", to: "qualified" });
  });

  it("creates a company when none matches, owned by the caller for unassigned leads", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow({ assignedToId: null, assignedTo: null }));
    db.company.findFirst.mockResolvedValue(null);
    db.company.create.mockResolvedValue({ id: 6, name: "Acme" });
    convertsTo(10, 20);

    const res = await request(app).post("/api/crm/leads/1/convert").set(as(FAKE_ADMIN)).send({});

    expect(res.status).toBe(200);
    expect(db.company.create.mock.calls[0][0].data).toEqual({ name: "Acme", ownerId: FAKE_ADMIN.id });
    expect(db.deal.create.mock.calls[0][0].data.assignedToId).toBe(FAKE_ADMIN.id);
  });

  it("skips the deal when createDeal is false", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow({ companyName: null }));
    convertsTo(10, null);

    const res = await request(app).post("/api/crm/leads/1/convert").set(as(FAKE_STAFF)).send({ createDeal: false });

    expect(res.status).toBe(200);
    expect(res.body.data.deal).toBeNull();
    expect(res.body.data.company).toBeNull();
    expect(db.deal.create).not.toHaveBeenCalled();
    expect(db.lead.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { convertedContactId: 10, convertedDealId: null } });
  });

  it("links an existing contact instead of creating one", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow({ status: "won" }));
    db.contact.findFirst.mockResolvedValue({ id: 3, company: { id: 2, name: "Globex", deletedAt: null } });
    convertsTo(3, 20);

    const res = await request(app).post("/api/crm/leads/1/convert").set(as(FAKE_ADMIN)).send({ contactId: 3 });

    expect(res.status).toBe(200);
    expect(res.body.data.company).toEqual({ id: 2, name: "Globex" });
    expect(db.contact.create).not.toHaveBeenCalled();
    // Won stays won, so no status change is logged.
    expect(db.lead.updateMany.mock.calls[0][0].data.status).toBe("won");
    expect(db.activity.create).not.toHaveBeenCalled();
  });

  it("answers 409 for a converted lead", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow({ convertedAt: new Date() }));

    const res = await request(app).post("/api/crm/leads/1/convert").set(as(FAKE_ADMIN)).send({});

    expect(res.status).toBe(409);
  });

  it("answers 409 when a concurrent convert won the race", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow());
    db.lead.updateMany.mockResolvedValue({ count: 0 });

    const res = await request(app).post("/api/crm/leads/1/convert").set(as(FAKE_ADMIN)).send({});

    expect(res.status).toBe(409);
    expect(db.contact.create).not.toHaveBeenCalled();
  });

  it("answers 422 for a lost lead", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow({ status: "lost", lostReason: "Budget" }));

    const res = await request(app).post("/api/crm/leads/1/convert").set(as(FAKE_ADMIN)).send({});

    expect(res.status).toBe(422);
  });

  it("answers 422 for an unknown company", async () => {
    db.lead.findFirst.mockResolvedValue(leadRow());
    db.company.findFirst.mockResolvedValue(null);

    const res = await request(app).post("/api/crm/leads/1/convert").set(as(FAKE_ADMIN)).send({ companyId: 99 });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("companyId");
  });

  it("answers 404 to staff for someone else's lead", async () => {
    db.lead.findFirst.mockResolvedValue(null);

    const res = await request(app).post("/api/crm/leads/2/convert").set(as(FAKE_STAFF)).send({});

    expect(res.status).toBe(404);
  });

  it("answers 403 to clients", async () => {
    const res = await request(app).post("/api/crm/leads/1/convert").set(as(FAKE_CLIENT)).send({});
    expect(res.status).toBe(403);
  });
});
