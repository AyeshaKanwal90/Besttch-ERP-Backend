import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/crm").crmPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { companyRow, contactRow, dealRow, MockPrisma, resetCrmMocks } from "./helpers/crm";

const app = createApp();
const db = prisma as unknown as MockPrisma;

const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetCrmMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("CRM access for clients", () => {
  it.each([
    ["get", "/api/crm/companies"],
    ["post", "/api/crm/companies"],
    ["get", "/api/crm/companies/1"],
    ["patch", "/api/crm/companies/1"],
    ["delete", "/api/crm/companies/1"],
    ["post", "/api/crm/companies/1/restore"],
    ["get", "/api/crm/contacts"],
    ["post", "/api/crm/contacts"],
    ["get", "/api/crm/contacts/1"],
    ["patch", "/api/crm/contacts/1"],
    ["delete", "/api/crm/contacts/1"],
    ["post", "/api/crm/contacts/1/restore"],
    ["get", "/api/crm/assignees"],
  ] as const)("answers 403 to %s %s", async (method, path) => {
    const res = await request(app)[method](path).set(as(FAKE_CLIENT)).send({});

    expect(res.status).toBe(403);
    expect(db.company.findMany).not.toHaveBeenCalled();
    expect(db.contact.findMany).not.toHaveBeenCalled();
  });

  it("answers 401 without a session", async () => {
    const res = await request(app).get("/api/crm/contacts");
    expect(res.status).toBe(401);
  });
});

describe("GET /api/crm/assignees", () => {
  it("lists active internal users for admins", async () => {
    db.user.findMany.mockResolvedValue([
      { id: 3, name: "Diego", email: "diego@besttech.com", role: { name: "staff" } },
    ]);

    const res = await request(app).get("/api/crm/assignees").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ id: 3, name: "Diego", email: "diego@besttech.com", role: "staff" }]);
    const where = db.user.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ deletedAt: null, status: "active", role: { name: { in: ["super_admin", "admin", "staff"] } } });
  });

  it("is refused to staff, who can't assign records", async () => {
    const res = await request(app).get("/api/crm/assignees").set(as(FAKE_STAFF));
    expect(res.status).toBe(403);
  });
});

describe("companies", () => {
  it("lists every company for admins with counts and open deal value", async () => {
    db.company.count.mockResolvedValue(1);
    db.company.findMany.mockResolvedValue([companyRow()]);

    const res = await request(app).get("/api/crm/companies?search=north&per_page=10").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.meta).toEqual({ current_page: 1, per_page: 10, total: 1, last_page: 1 });
    expect(res.body.data[0]).toMatchObject({
      id: 1,
      name: "Northwind",
      owner: { id: 2 },
      contactCount: 2,
      dealCount: 1,
      openDealValue: 1750.5,
      deletedAt: null,
    });
    expect(res.body.data[0]._count).toBeUndefined();
    const scope = db.company.findMany.mock.calls[0][0].where.AND[0];
    expect(scope).toEqual({ deletedAt: null });
  });

  it("limits staff to companies linked to them", async () => {
    db.company.count.mockResolvedValue(0);
    db.company.findMany.mockResolvedValue([]);

    const res = await request(app).get("/api/crm/companies").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    const scope = db.company.findMany.mock.calls[0][0].where.AND[0];
    expect(scope.deletedAt).toBeNull();
    expect(scope.OR).toEqual([
      { ownerId: FAKE_STAFF.id },
      { contacts: { some: { ownerId: FAKE_STAFF.id, deletedAt: null } } },
      { deals: { some: { assignedToId: FAKE_STAFF.id, deletedAt: null } } },
    ]);
  });

  it("lists archived companies for admins only", async () => {
    db.company.count.mockResolvedValue(0);
    db.company.findMany.mockResolvedValue([]);

    const admin = await request(app).get("/api/crm/companies?archived=true").set(as(FAKE_ADMIN));
    const staff = await request(app).get("/api/crm/companies?archived=true").set(as(FAKE_STAFF));

    expect(admin.status).toBe(200);
    expect(db.company.findMany.mock.calls[0][0].where.AND[0]).toEqual({ deletedAt: { not: null } });
    expect(staff.status).toBe(403);
  });

  it("creates a company", async () => {
    db.company.create.mockResolvedValue(companyRow({ id: 9, name: "Globex", _count: { contacts: 0, deals: 0 }, deals: [] }));

    const res = await request(app).post("/api/crm/companies").set(as(FAKE_ADMIN)).send({ name: "Globex", email: "" });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ id: 9, name: "Globex", openDealValue: 0 });
    expect(db.company.create.mock.calls[0][0].data).toEqual({ name: "Globex", email: null });
  });

  it("validates the body", async () => {
    const res = await request(app).post("/api/crm/companies").set(as(FAKE_ADMIN)).send({ email: "nope" });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("name");
    expect(res.body.errors).toHaveProperty("email");
  });

  it("rejects an owner who isn't an active internal user", async () => {
    db.user.findFirst.mockResolvedValue(null);

    const res = await request(app).post("/api/crm/companies").set(as(FAKE_ADMIN)).send({ name: "Globex", ownerId: 4 });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("ownerId");
  });

  it("does not let staff create or edit companies", async () => {
    const create = await request(app).post("/api/crm/companies").set(as(FAKE_STAFF)).send({ name: "Globex" });
    const update = await request(app).patch("/api/crm/companies/1").set(as(FAKE_STAFF)).send({ name: "Globex" });

    expect(create.status).toBe(403);
    expect(update.status).toBe(403);
    expect(db.company.create).not.toHaveBeenCalled();
  });

  it("returns the detail with the contacts and deals the caller can see", async () => {
    db.company.findFirst.mockResolvedValue(companyRow());
    db.contact.findMany.mockResolvedValue([contactRow()]);
    db.deal.findMany.mockResolvedValue([dealRow()]);

    const res = await request(app).get("/api/crm/companies/1").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data.contacts[0]).toMatchObject({ id: 1, fullName: "Maria Lopez" });
    expect(res.body.data.deals[0]).toMatchObject({ id: 1, value: 5000 });
    expect(db.contact.findMany.mock.calls[0][0].where.AND[1]).toMatchObject({ ownerId: FAKE_STAFF.id });
    expect(db.deal.findMany.mock.calls[0][0].where.AND[1]).toMatchObject({ assignedToId: FAKE_STAFF.id });
  });

  it("answers 404 for a company outside the caller's scope", async () => {
    db.company.findFirst.mockResolvedValue(null);

    const res = await request(app).get("/api/crm/companies/5").set(as(FAKE_STAFF));

    expect(res.status).toBe(404);
  });

  it("updates a company", async () => {
    db.company.findFirst.mockResolvedValue(companyRow());
    db.company.update.mockResolvedValue(companyRow({ name: "Northwind Ltd" }));

    const res = await request(app).patch("/api/crm/companies/1").set(as(FAKE_ADMIN)).send({ name: "Northwind Ltd" });

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe("Northwind Ltd");
  });

  it("refuses to archive a company that still has contacts or deals", async () => {
    db.company.findFirst.mockResolvedValue({ id: 1, _count: { contacts: 1, deals: 0 } });

    const res = await request(app).delete("/api/crm/companies/1").set(as(FAKE_ADMIN));

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Company still has contacts or deals");
    expect(db.company.update).not.toHaveBeenCalled();
  });

  it("archives a company", async () => {
    db.company.findFirst.mockResolvedValue({ id: 1, _count: { contacts: 0, deals: 0 } });
    db.company.update.mockResolvedValue({});

    const res = await request(app).delete("/api/crm/companies/1").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Company archived");
    expect(db.company.update.mock.calls[0][0].data.deletedAt).toBeInstanceOf(Date);
    expect(db.company.delete).not.toHaveBeenCalled();
  });

  it("keeps permanent delete for super admins", async () => {
    const res = await request(app).delete("/api/crm/companies/1?permanent=true").set(as(FAKE_ADMIN));

    expect(res.status).toBe(403);
    expect(res.body.message).toBe("Only a Super Admin can permanently delete CRM records");
    expect(db.company.delete).not.toHaveBeenCalled();
  });

  it("permanently deletes a company, archived ones included", async () => {
    db.company.findFirst.mockResolvedValue({ id: 1, _count: { contacts: 0, deals: 0 } });
    db.company.delete.mockResolvedValue({});

    const res = await request(app).delete("/api/crm/companies/1?permanent=true").set(as(FAKE_SUPER_ADMIN));

    expect(res.status).toBe(200);
    expect(db.company.delete).toHaveBeenCalledWith({ where: { id: 1 } });
    expect(db.company.findFirst.mock.calls[0][0].where.AND[1]).toEqual({});
  });

  it("restores an archived company", async () => {
    db.company.findFirst.mockResolvedValue({ id: 1 });
    db.company.update.mockResolvedValue(companyRow());

    const res = await request(app).post("/api/crm/companies/1/restore").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(db.company.findFirst.mock.calls[0][0].where.AND[1]).toEqual({ deletedAt: { not: null } });
    expect(db.company.update.mock.calls[0][0].data).toEqual({ deletedAt: null });
  });

  it("answers 404 when restoring a company that isn't archived", async () => {
    db.company.findFirst.mockResolvedValue(null);

    const res = await request(app).post("/api/crm/companies/1/restore").set(as(FAKE_ADMIN));

    expect(res.status).toBe(404);
  });
});

describe("contacts", () => {
  it("lists every contact for admins", async () => {
    db.contact.count.mockResolvedValue(1);
    db.contact.findMany.mockResolvedValue([contactRow()]);

    const res = await request(app).get("/api/crm/contacts?sort=name").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toEqual(
      expect.objectContaining({
        fullName: "Maria Lopez",
        company: { id: 1, name: "Northwind" },
        owner: expect.objectContaining({ id: 3 }),
        user: null,
        dealCount: 1,
        openTaskCount: 2,
      })
    );
    expect(res.body.data[0].ownerId).toBeUndefined();
    expect(db.contact.findMany.mock.calls[0][0].orderBy[0]).toEqual({ firstName: "asc" });
  });

  it("limits staff to the contacts they own", async () => {
    db.contact.count.mockResolvedValue(0);
    db.contact.findMany.mockResolvedValue([]);

    const res = await request(app).get("/api/crm/contacts?ownerId=2").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    const where = db.contact.findMany.mock.calls[0][0].where;
    expect(where.AND[0]).toEqual({ deletedAt: null, ownerId: FAKE_STAFF.id });
    expect(where.AND[3]).toEqual({ ownerId: 2 });
  });

  it("hides an archived company on a contact", async () => {
    db.contact.count.mockResolvedValue(1);
    db.contact.findMany.mockResolvedValue([contactRow({ company: { id: 1, name: "Old", deletedAt: new Date() } })]);

    const res = await request(app).get("/api/crm/contacts").set(as(FAKE_ADMIN));

    expect(res.body.data[0].company).toBeNull();
  });

  it("creates a contact", async () => {
    db.company.findFirst.mockResolvedValue({ id: 1 });
    db.contact.create.mockResolvedValue(contactRow({ id: 7 }));

    const res = await request(app)
      .post("/api/crm/contacts")
      .set(as(FAKE_ADMIN))
      .send({ firstName: "Maria", lastName: "Lopez", companyId: 1 });

    expect(res.status).toBe(201);
    expect(res.body.data.id).toBe(7);
  });

  it("rejects a portal user that isn't a client", async () => {
    db.user.findFirst.mockResolvedValue(null);

    const res = await request(app).post("/api/crm/contacts").set(as(FAKE_ADMIN)).send({ firstName: "Maria", userId: 3 });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("userId");
  });

  it("rejects a portal user already linked to another contact", async () => {
    db.user.findFirst.mockResolvedValue({ id: 4, contact: { id: 2 } });

    const res = await request(app).post("/api/crm/contacts").set(as(FAKE_ADMIN)).send({ firstName: "Maria", userId: 4 });

    expect(res.status).toBe(422);
  });

  it("does not let staff create or delete contacts", async () => {
    const create = await request(app).post("/api/crm/contacts").set(as(FAKE_STAFF)).send({ firstName: "Maria" });
    const remove = await request(app).delete("/api/crm/contacts/1").set(as(FAKE_STAFF));

    expect(create.status).toBe(403);
    expect(remove.status).toBe(403);
  });

  it("returns the detail with deals and the source lead", async () => {
    db.contact.findFirst.mockResolvedValue(contactRow());
    db.deal.findMany.mockResolvedValue([dealRow()]);
    db.lead.findFirst.mockResolvedValue({ id: 4, name: "Maria Lopez" });

    const res = await request(app).get("/api/crm/contacts/1").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data.convertedFromLead).toEqual({ id: 4, name: "Maria Lopez" });
    expect(res.body.data.deals).toHaveLength(1);
    expect(db.contact.findFirst.mock.calls[0][0].where.AND[1]).toEqual({ deletedAt: null, ownerId: FAKE_STAFF.id });
  });

  it("answers 404 for someone else's contact", async () => {
    db.contact.findFirst.mockResolvedValue(null);

    const res = await request(app).patch("/api/crm/contacts/2").set(as(FAKE_STAFF)).send({ notes: "Hi" });

    expect(res.status).toBe(404);
  });

  it("lets staff edit the notes of their own contact", async () => {
    db.contact.findFirst.mockResolvedValue(contactRow({ ownerId: FAKE_STAFF.id }));
    db.contact.update.mockResolvedValue(contactRow({ notes: "Prefers email" }));

    const res = await request(app).patch("/api/crm/contacts/1").set(as(FAKE_STAFF)).send({ notes: "Prefers email" });

    expect(res.status).toBe(200);
    expect(res.body.data.notes).toBe("Prefers email");
    expect(db.contact.update.mock.calls[0][0].data).toEqual({ notes: "Prefers email" });
  });

  it("refuses staff edits to anything but notes", async () => {
    db.contact.findFirst.mockResolvedValue(contactRow({ ownerId: FAKE_STAFF.id }));

    const res = await request(app)
      .patch("/api/crm/contacts/1")
      .set(as(FAKE_STAFF))
      .send({ notes: "Hi", email: "new@acme.test" });

    expect(res.status).toBe(403);
    expect(db.contact.update).not.toHaveBeenCalled();
  });

  it("lets admins edit every field", async () => {
    db.contact.findFirst.mockResolvedValue(contactRow());
    db.contact.update.mockResolvedValue(contactRow({ email: "new@acme.test" }));

    const res = await request(app).patch("/api/crm/contacts/1").set(as(FAKE_ADMIN)).send({ email: "new@acme.test" });

    expect(res.status).toBe(200);
  });

  it("refuses to archive a contact with live deals", async () => {
    db.contact.findFirst.mockResolvedValue({ id: 1, _count: { deals: 2 } });

    const res = await request(app).delete("/api/crm/contacts/1").set(as(FAKE_ADMIN));

    expect(res.status).toBe(422);
  });

  it("archives, permanently deletes and restores a contact", async () => {
    db.contact.findFirst.mockResolvedValue({ id: 1, _count: { deals: 0 } });
    db.contact.update.mockResolvedValue(contactRow());
    db.contact.delete.mockResolvedValue({});

    const archive = await request(app).delete("/api/crm/contacts/1").set(as(FAKE_ADMIN));
    const forbidden = await request(app).delete("/api/crm/contacts/1?permanent=true").set(as(FAKE_ADMIN));
    const permanent = await request(app).delete("/api/crm/contacts/1?permanent=true").set(as(FAKE_SUPER_ADMIN));
    const restore = await request(app).post("/api/crm/contacts/1/restore").set(as(FAKE_ADMIN));

    expect(archive.status).toBe(200);
    expect(forbidden.status).toBe(403);
    expect(permanent.status).toBe(200);
    expect(db.contact.delete).toHaveBeenCalledTimes(1);
    expect(restore.status).toBe(200);
    expect(restore.body.data.fullName).toBe("Maria Lopez");
  });
});
