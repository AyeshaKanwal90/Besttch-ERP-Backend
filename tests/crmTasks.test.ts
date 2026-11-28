import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/crm").crmPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { activityRow, MockPrisma, resetCrmMocks, taskRow } from "./helpers/crm";

const app = createApp();
const db = prisma as unknown as MockPrisma;

const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetCrmMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("task and activity access", () => {
  it.each([
    ["get", "/api/crm/tasks"],
    ["post", "/api/crm/tasks"],
    ["patch", "/api/crm/tasks/1"],
    ["delete", "/api/crm/tasks/1"],
    ["post", "/api/crm/tasks/1/restore"],
    ["get", "/api/crm/activities"],
    ["post", "/api/crm/activities"],
  ] as const)("answers 403 to clients on %s %s", async (method, path) => {
    const res = await request(app)[method](path).set(as(FAKE_CLIENT)).send({});
    expect(res.status).toBe(403);
  });
});

describe("GET /api/crm/tasks", () => {
  it("lists tasks soonest first with overdue and link", async () => {
    db.task.count.mockResolvedValue(2);
    db.task.findMany.mockResolvedValue([
      taskRow({ id: 1, dueAt: new Date("2020-01-01"), contact: { id: 4, firstName: "Maria", lastName: null, deletedAt: null } }),
      taskRow({ id: 2, dueAt: new Date("2999-01-01"), status: "done", deal: { id: 7, title: "Big deal", deletedAt: null } }),
    ]);

    const res = await request(app).get("/api/crm/tasks").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ overdue: true, link: { type: "contact", id: 4, label: "Maria" } });
    expect(res.body.data[1]).toMatchObject({ overdue: false, link: { type: "deal", id: 7, label: "Big deal" } });
    expect(res.body.data[0].assignedToId).toBeUndefined();
    expect(db.task.findMany.mock.calls[0][0].orderBy[0]).toEqual({ dueAt: { sort: "asc", nulls: "last" } });
  });

  it("limits staff to their own tasks", async () => {
    db.task.count.mockResolvedValue(0);
    db.task.findMany.mockResolvedValue([]);

    await request(app).get("/api/crm/tasks?status=open&due=overdue&leadId=3").set(as(FAKE_STAFF));

    const and = db.task.findMany.mock.calls[0][0].where.AND;
    expect(and[0]).toEqual({ deletedAt: null, assignedToId: FAKE_STAFF.id });
    expect(and).toContainEqual({ status: "open" });
    expect(and).toContainEqual({ status: "open", dueAt: { lt: expect.any(Date) } });
    expect(and).toContainEqual({ leadId: 3 });
  });

  it("filters tasks due today", async () => {
    db.task.count.mockResolvedValue(0);
    db.task.findMany.mockResolvedValue([]);

    await request(app).get("/api/crm/tasks?due=today").set(as(FAKE_ADMIN));

    const window = db.task.findMany.mock.calls[0][0].where.AND[2].dueAt;
    expect(window.lt.getTime() - window.gte.getTime()).toBe(24 * 60 * 60 * 1000);
    expect(window.gte.getHours()).toBe(0);
  });

  it("lists archived tasks for admins only", async () => {
    db.task.count.mockResolvedValue(0);
    db.task.findMany.mockResolvedValue([]);

    const admin = await request(app).get("/api/crm/tasks?archived=true").set(as(FAKE_ADMIN));
    const staff = await request(app).get("/api/crm/tasks?archived=true").set(as(FAKE_STAFF));

    expect(admin.status).toBe(200);
    expect(staff.status).toBe(403);
  });
});

describe("POST /api/crm/tasks", () => {
  it("lets admins assign a task to anyone", async () => {
    db.user.findFirst.mockResolvedValue({ id: 3 });
    db.lead.findFirst.mockResolvedValue({ id: 2 });
    db.task.create.mockResolvedValue(taskRow({ lead: { id: 2, name: "Sam", deletedAt: null } }));

    const res = await request(app)
      .post("/api/crm/tasks")
      .set(as(FAKE_ADMIN))
      .send({ title: "Call back", assignedToId: 3, leadId: 2, dueAt: "2026-12-01T09:00:00Z", priority: "high" });

    expect(res.status).toBe(201);
    expect(res.body.data.link).toEqual({ type: "lead", id: 2, label: "Sam" });
    expect(db.task.create.mock.calls[0][0].data).toMatchObject({
      title: "Call back",
      assignedToId: 3,
      createdById: FAKE_ADMIN.id,
      leadId: 2,
      priority: "high",
    });
  });

  it("assigns staff tasks to the caller", async () => {
    db.task.create.mockResolvedValue(taskRow());

    const res = await request(app).post("/api/crm/tasks").set(as(FAKE_STAFF)).send({ title: "Follow up" });

    expect(res.status).toBe(201);
    expect(db.task.create.mock.calls[0][0].data.assignedToId).toBe(FAKE_STAFF.id);
  });

  it("refuses staff tasks for someone else", async () => {
    const res = await request(app).post("/api/crm/tasks").set(as(FAKE_STAFF)).send({ title: "Follow up", assignedToId: 5 });

    expect(res.status).toBe(403);
    expect(db.task.create).not.toHaveBeenCalled();
  });

  it("answers 404 when the linked record isn't visible to staff", async () => {
    db.deal.findFirst.mockResolvedValue(null);

    const res = await request(app).post("/api/crm/tasks").set(as(FAKE_STAFF)).send({ title: "Follow up", dealId: 9 });

    expect(res.status).toBe(404);
    expect(db.deal.findFirst.mock.calls[0][0].where.AND[1]).toEqual({ deletedAt: null, assignedToId: FAKE_STAFF.id });
  });

  it("allows at most one link", async () => {
    const res = await request(app).post("/api/crm/tasks").set(as(FAKE_ADMIN)).send({ title: "X", leadId: 1, dealId: 2 });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("link");
  });
});

describe("PATCH /api/crm/tasks/:id", () => {
  it("completes a task and stamps completedAt", async () => {
    db.task.findFirst.mockResolvedValue(taskRow());
    db.task.update.mockResolvedValue(taskRow({ status: "done", completedAt: new Date() }));

    const res = await request(app).patch("/api/crm/tasks/1").set(as(FAKE_STAFF)).send({ status: "done" });

    expect(res.status).toBe(200);
    expect(db.task.update.mock.calls[0][0].data.completedAt).toBeInstanceOf(Date);
  });

  it("clears completedAt when a task reopens", async () => {
    db.task.findFirst.mockResolvedValue(taskRow({ status: "done", completedAt: new Date() }));
    db.task.update.mockResolvedValue(taskRow());

    await request(app).patch("/api/crm/tasks/1").set(as(FAKE_STAFF)).send({ status: "open" });

    expect(db.task.update.mock.calls[0][0].data.completedAt).toBeNull();
  });

  it("does not let staff reassign their tasks", async () => {
    db.task.findFirst.mockResolvedValue(taskRow());

    const res = await request(app).patch("/api/crm/tasks/1").set(as(FAKE_STAFF)).send({ assignedToId: 5 });

    expect(res.status).toBe(403);
    expect(db.task.update).not.toHaveBeenCalled();
  });

  it("answers 404 for someone else's task", async () => {
    db.task.findFirst.mockResolvedValue(null);

    const res = await request(app).patch("/api/crm/tasks/2").set(as(FAKE_STAFF)).send({ title: "Mine now" });

    expect(res.status).toBe(404);
  });

  it("lets admins reassign a task", async () => {
    db.task.findFirst.mockResolvedValue(taskRow());
    db.user.findFirst.mockResolvedValue({ id: 5 });
    db.task.update.mockResolvedValue(taskRow({ assignedTo: { id: 5, name: "Priya", email: "p@b.com" } }));

    const res = await request(app).patch("/api/crm/tasks/1").set(as(FAKE_ADMIN)).send({ assignedToId: 5 });

    expect(res.status).toBe(200);
    expect(res.body.data.assignedTo.id).toBe(5);
  });
});

describe("archiving tasks", () => {
  it("is for task managers only", async () => {
    const res = await request(app).delete("/api/crm/tasks/1").set(as(FAKE_STAFF));
    expect(res.status).toBe(403);
  });

  it("archives, permanently deletes and restores a task", async () => {
    db.task.findFirst.mockResolvedValue({ id: 1 });
    db.task.update.mockResolvedValue(taskRow());
    db.task.delete.mockResolvedValue({});

    const archive = await request(app).delete("/api/crm/tasks/1").set(as(FAKE_ADMIN));
    const forbidden = await request(app).delete("/api/crm/tasks/1?permanent=true").set(as(FAKE_ADMIN));
    const permanent = await request(app).delete("/api/crm/tasks/1?permanent=true").set(as(FAKE_SUPER_ADMIN));
    const restore = await request(app).post("/api/crm/tasks/1/restore").set(as(FAKE_ADMIN));

    expect([archive.status, forbidden.status, permanent.status, restore.status]).toEqual([200, 403, 200, 200]);
    expect(db.task.update.mock.calls[0][0].data.deletedAt).toBeInstanceOf(Date);
    expect(db.task.delete).toHaveBeenCalledTimes(1);
    expect(db.task.update.mock.calls[1][0].data).toEqual({ deletedAt: null });
  });
});

describe("GET /api/crm/activities", () => {
  it("returns a contact's timeline, including its deals and source lead", async () => {
    db.contact.findFirst.mockResolvedValue({ id: 4 });
    db.activity.count.mockResolvedValue(1);
    db.activity.findMany.mockResolvedValue([activityRow()]);

    const res = await request(app).get("/api/crm/activities?contactId=4").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ type: "note", user: { id: 3 }, link: { type: "lead", id: 1, label: "Sam Carter" } });
    const args = db.activity.findMany.mock.calls[0][0];
    expect(args.where.AND[0]).toEqual({
      OR: [
        { contactId: 4 },
        { deal: { contactId: 4, deletedAt: null } },
        { lead: { convertedContactId: 4, deletedAt: null } },
      ],
    });
    expect(args.orderBy).toEqual([{ occurredAt: "desc" }, { id: "desc" }]);
  });

  it("returns a company's timeline", async () => {
    db.company.findFirst.mockResolvedValue({ id: 2 });
    db.activity.count.mockResolvedValue(0);
    db.activity.findMany.mockResolvedValue([]);

    await request(app).get("/api/crm/activities?companyId=2&type=call").set(as(FAKE_ADMIN));

    const and = db.activity.findMany.mock.calls[0][0].where.AND;
    expect(and[0].OR).toContainEqual({ contact: { companyId: 2, deletedAt: null } });
    expect(and[1]).toEqual({ type: "call" });
  });

  it("answers 404 for a record outside the caller's scope", async () => {
    db.deal.findFirst.mockResolvedValue(null);

    const res = await request(app).get("/api/crm/activities?dealId=9").set(as(FAKE_STAFF));

    expect(res.status).toBe(404);
    expect(db.activity.findMany).not.toHaveBeenCalled();
  });

  it("returns a feed scoped to what staff can see", async () => {
    db.activity.count.mockResolvedValue(0);
    db.activity.findMany.mockResolvedValue([]);

    const res = await request(app).get("/api/crm/activities").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    const feed = db.activity.findMany.mock.calls[0][0].where.AND[0].OR;
    expect(feed).toContainEqual({ contactId: { not: null }, contact: { deletedAt: null, ownerId: FAKE_STAFF.id } });
    expect(feed).toContainEqual({ leadId: { not: null }, lead: { deletedAt: null, assignedToId: FAKE_STAFF.id } });
    expect(feed).toContainEqual({ dealId: { not: null }, deal: { deletedAt: null, assignedToId: FAKE_STAFF.id } });
  });

  it("filters by one record at a time", async () => {
    const res = await request(app).get("/api/crm/activities?leadId=1&dealId=2").set(as(FAKE_ADMIN));
    expect(res.status).toBe(422);
  });
});

describe("POST /api/crm/activities", () => {
  it("logs a call on a visible lead", async () => {
    db.lead.findFirst.mockResolvedValue({ id: 1 });
    db.activity.create.mockResolvedValue(activityRow({ type: "call", body: "Left a voicemail" }));

    const res = await request(app)
      .post("/api/crm/activities")
      .set(as(FAKE_STAFF))
      .send({ type: "call", body: "Left a voicemail", leadId: 1 });

    expect(res.status).toBe(201);
    expect(res.body.data.type).toBe("call");
    expect(db.activity.create.mock.calls[0][0].data).toMatchObject({ type: "call", leadId: 1, userId: FAKE_STAFF.id });
  });

  it("refuses status_change entries from clients of the API", async () => {
    const res = await request(app)
      .post("/api/crm/activities")
      .set(as(FAKE_ADMIN))
      .send({ type: "status_change", body: "Fake", leadId: 1 });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("type");
  });

  it("needs exactly one record", async () => {
    const none = await request(app).post("/api/crm/activities").set(as(FAKE_ADMIN)).send({ type: "note", body: "Hi" });
    const two = await request(app)
      .post("/api/crm/activities")
      .set(as(FAKE_ADMIN))
      .send({ type: "note", body: "Hi", leadId: 1, dealId: 2 });

    expect(none.status).toBe(422);
    expect(two.status).toBe(422);
  });

  it("answers 404 for a record outside the caller's scope", async () => {
    db.contact.findFirst.mockResolvedValue(null);

    const res = await request(app).post("/api/crm/activities").set(as(FAKE_STAFF)).send({ type: "note", body: "Hi", contactId: 8 });

    expect(res.status).toBe(404);
    expect(db.activity.create).not.toHaveBeenCalled();
  });
});
