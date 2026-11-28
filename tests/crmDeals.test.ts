import request from "supertest";
import { Prisma } from "@prisma/client";

jest.mock("../src/config/prisma", () => require("./helpers/crm").crmPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { dealRow, MockPrisma, resetCrmMocks } from "./helpers/crm";

const app = createApp();
const db = prisma as unknown as MockPrisma;

const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetCrmMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("deal access", () => {
  it.each([
    ["get", "/api/crm/deals"],
    ["get", "/api/crm/deals/board"],
    ["post", "/api/crm/deals"],
    ["get", "/api/crm/deals/1"],
    ["patch", "/api/crm/deals/1"],
    ["post", "/api/crm/deals/1/move"],
    ["delete", "/api/crm/deals/1"],
    ["post", "/api/crm/deals/1/restore"],
  ] as const)("answers 403 to clients on %s %s", async (method, path) => {
    const res = await request(app)[method](path).set(as(FAKE_CLIENT)).send({});
    expect(res.status).toBe(403);
  });

  it("does not let staff create, edit, archive or restore deals", async () => {
    const results = await Promise.all([
      request(app).post("/api/crm/deals").set(as(FAKE_STAFF)).send({ title: "X" }),
      request(app).patch("/api/crm/deals/1").set(as(FAKE_STAFF)).send({ title: "X" }),
      request(app).delete("/api/crm/deals/1").set(as(FAKE_STAFF)),
      request(app).post("/api/crm/deals/1/restore").set(as(FAKE_STAFF)),
    ]);
    expect(results.map((r) => r.status)).toEqual([403, 403, 403, 403]);
  });
});

describe("GET /api/crm/deals", () => {
  it("lists deals with value as a number", async () => {
    db.deal.count.mockResolvedValue(1);
    db.deal.findMany.mockResolvedValue([dealRow({ value: new Prisma.Decimal("1234.50") })]);

    const res = await request(app).get("/api/crm/deals?sort=value&direction=asc").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({
      value: 1234.5,
      company: { id: 1, name: "Acme" },
      contact: { id: 1, fullName: "Sam Carter" },
      lead: null,
      assignedTo: { id: 3 },
    });
    expect(db.deal.findMany.mock.calls[0][0].orderBy[0]).toEqual({ value: "asc" });
  });

  it("limits staff to deals assigned to them", async () => {
    db.deal.count.mockResolvedValue(0);
    db.deal.findMany.mockResolvedValue([]);

    await request(app).get("/api/crm/deals?stage=won").set(as(FAKE_STAFF));

    const and = db.deal.findMany.mock.calls[0][0].where.AND;
    expect(and[0]).toEqual({ deletedAt: null, assignedToId: FAKE_STAFF.id });
    expect(and).toContainEqual({ stage: "won" });
  });

  it("lists archived deals for admins only", async () => {
    db.deal.count.mockResolvedValue(0);
    db.deal.findMany.mockResolvedValue([]);

    const admin = await request(app).get("/api/crm/deals?archived=true").set(as(FAKE_ADMIN));
    const staff = await request(app).get("/api/crm/deals?archived=true").set(as(FAKE_STAFF));

    expect(admin.status).toBe(200);
    expect(staff.status).toBe(403);
  });
});

describe("GET /api/crm/deals/board", () => {
  it("returns all five stages in order with counts and totals", async () => {
    db.deal.findMany.mockResolvedValue([
      dealRow({ id: 1, stage: "new", position: 0, value: new Prisma.Decimal("0.10") }),
      dealRow({ id: 2, stage: "new", position: 1, value: new Prisma.Decimal("0.20") }),
      dealRow({ id: 3, stage: "won", position: 0, value: new Prisma.Decimal(900) }),
    ]);

    const res = await request(app).get("/api/crm/deals/board").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    const stages = res.body.data.stages;
    expect(stages.map((s: { stage: string }) => s.stage)).toEqual(["new", "contacted", "qualified", "won", "lost"]);
    expect(stages[0]).toMatchObject({ count: 2, totalValue: 0.3 });
    expect(stages[0].deals.map((d: { id: number }) => d.id)).toEqual([1, 2]);
    expect(stages[1]).toMatchObject({ count: 0, totalValue: 0, deals: [] });
    expect(stages[3]).toMatchObject({ count: 1, totalValue: 900 });
    expect(db.deal.findMany.mock.calls[0][0].where.AND[0]).toEqual({ deletedAt: null, assignedToId: FAKE_STAFF.id });
  });
});

describe("POST /api/crm/deals", () => {
  it("creates a deal on top of its column", async () => {
    db.company.findFirst.mockResolvedValue({ id: 1 });
    db.deal.updateMany.mockResolvedValue({ count: 2 });
    db.deal.create.mockResolvedValue(dealRow({ id: 8, stage: "new" }));

    const res = await request(app)
      .post("/api/crm/deals")
      .set(as(FAKE_ADMIN))
      .send({ title: "Acme - Website", value: 5000, companyId: 1, expectedCloseDate: "2026-12-15" });

    expect(res.status).toBe(201);
    expect(db.deal.updateMany).toHaveBeenCalledWith({
      where: { stage: "new", deletedAt: null },
      data: { position: { increment: 1 } },
    });
    expect(db.deal.create.mock.calls[0][0].data).toMatchObject({ stage: "new", position: 0, value: 5000, closedAt: null });
    expect(db.deal.create.mock.calls[0][0].data.expectedCloseDate).toEqual(new Date("2026-12-15"));
  });

  it("rejects links to records that don't exist", async () => {
    db.company.findFirst.mockResolvedValue(null);

    const res = await request(app).post("/api/crm/deals").set(as(FAKE_ADMIN)).send({ title: "X", companyId: 99 });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("companyId");
  });

  it("needs a lost reason for a lost deal and sets closedAt for closed ones", async () => {
    const lost = await request(app).post("/api/crm/deals").set(as(FAKE_ADMIN)).send({ title: "X", stage: "lost" });
    expect(lost.status).toBe(422);

    db.deal.updateMany.mockResolvedValue({ count: 0 });
    db.deal.create.mockResolvedValue(dealRow({ stage: "won" }));
    const won = await request(app).post("/api/crm/deals").set(as(FAKE_ADMIN)).send({ title: "X", stage: "won" });
    expect(won.status).toBe(201);
    expect(db.deal.create.mock.calls[0][0].data.closedAt).toBeInstanceOf(Date);
  });

  it("validates the value", async () => {
    const res = await request(app).post("/api/crm/deals").set(as(FAKE_ADMIN)).send({ title: "X", value: -5 });
    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("value");
  });
});

describe("PATCH /api/crm/deals/:id", () => {
  it("updates a deal", async () => {
    db.deal.findFirst.mockResolvedValue(dealRow());
    db.deal.update.mockResolvedValue(dealRow({ title: "Bigger deal" }));

    const res = await request(app).patch("/api/crm/deals/1").set(as(FAKE_ADMIN)).send({ title: "Bigger deal" });

    expect(res.status).toBe(200);
    expect(res.body.data.title).toBe("Bigger deal");
  });

  it("refuses a stage change", async () => {
    const res = await request(app).patch("/api/crm/deals/1").set(as(FAKE_ADMIN)).send({ stage: "won" });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("stage");
    expect(db.deal.update).not.toHaveBeenCalled();
  });
});

describe("POST /api/crm/deals/:id/move", () => {
  function columns(target: { id: number; position: number }[], source: { id: number; position: number }[] = []) {
    db.deal.findMany.mockResolvedValueOnce(target).mockResolvedValueOnce(source);
  }

  it("moves a deal into another column and renumbers both", async () => {
    db.deal.findFirst
      .mockResolvedValueOnce(dealRow({ stage: "qualified", position: 0 }))
      .mockResolvedValueOnce(dealRow({ stage: "won" }));
    columns(
      [
        { id: 5, position: 0 },
        { id: 6, position: 1 },
      ],
      [{ id: 7, position: 1 }]
    );
    db.deal.update.mockResolvedValue({});
    db.activity.create.mockResolvedValue({});

    const res = await request(app).post("/api/crm/deals/1/move").set(as(FAKE_STAFF)).send({ stage: "won", position: 1 });

    expect(res.status).toBe(200);
    const updates = db.deal.update.mock.calls.map((call) => call[0]);
    expect(updates[0]).toMatchObject({ where: { id: 1 }, data: { stage: "won", position: 1, lostReason: null } });
    expect(updates[0].data.closedAt).toBeInstanceOf(Date);
    expect(updates).toContainEqual({ where: { id: 6 }, data: { position: 2 } });
    expect(updates).toContainEqual({ where: { id: 7 }, data: { position: 0 } });
    expect(updates).not.toContainEqual({ where: { id: 5 }, data: { position: 0 } });
    expect(db.activity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ dealId: 1, type: "status_change", meta: { from: "qualified", to: "won" } }),
    });
  });

  it("reorders within a column without an activity", async () => {
    db.deal.findFirst.mockResolvedValue(dealRow({ stage: "new", position: 2 }));
    columns([
      { id: 5, position: 0 },
      { id: 6, position: 1 },
    ]);
    db.deal.update.mockResolvedValue({});

    const res = await request(app).post("/api/crm/deals/1/move").set(as(FAKE_ADMIN)).send({ stage: "new" });

    expect(res.status).toBe(200);
    expect(db.deal.update.mock.calls[0][0].data).toMatchObject({ stage: "new", position: 0, closedAt: null });
    expect(db.activity.create).not.toHaveBeenCalled();
  });

  it("clamps the position to the end of the column", async () => {
    db.deal.findFirst.mockResolvedValue(dealRow({ stage: "new" }));
    columns([{ id: 5, position: 0 }], []);
    db.deal.update.mockResolvedValue({});
    db.activity.create.mockResolvedValue({});

    await request(app).post("/api/crm/deals/1/move").set(as(FAKE_ADMIN)).send({ stage: "contacted", position: 40 });

    expect(db.deal.update.mock.calls[0][0].data.position).toBe(1);
  });

  it("needs a lost reason to move a deal to lost", async () => {
    db.deal.findFirst.mockResolvedValue(dealRow());

    const res = await request(app).post("/api/crm/deals/1/move").set(as(FAKE_STAFF)).send({ stage: "lost" });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("lostReason");
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("clears closedAt and the lost reason when a deal reopens", async () => {
    db.deal.findFirst.mockResolvedValue(dealRow({ stage: "lost", lostReason: "Price", closedAt: new Date() }));
    columns([], []);
    db.deal.update.mockResolvedValue({});
    db.activity.create.mockResolvedValue({});

    await request(app).post("/api/crm/deals/1/move").set(as(FAKE_ADMIN)).send({ stage: "qualified" });

    expect(db.deal.update.mock.calls[0][0].data).toMatchObject({ closedAt: null, lostReason: null });
  });

  it("validates the stage", async () => {
    const res = await request(app).post("/api/crm/deals/1/move").set(as(FAKE_ADMIN)).send({ stage: "archived" });
    expect(res.status).toBe(422);
  });

  it("answers 404 for a deal outside the caller's scope", async () => {
    db.deal.findFirst.mockResolvedValue(null);

    const res = await request(app).post("/api/crm/deals/9/move").set(as(FAKE_STAFF)).send({ stage: "won" });

    expect(res.status).toBe(404);
  });
});

describe("archiving deals", () => {
  it("archives a deal and closes the gap in its column", async () => {
    db.deal.findFirst.mockResolvedValue({ id: 1, stage: "new" });
    db.deal.update.mockResolvedValue({});
    db.deal.findMany.mockResolvedValue([{ id: 4, position: 1 }]);

    const res = await request(app).delete("/api/crm/deals/1").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(db.deal.update.mock.calls[0][0].data.deletedAt).toBeInstanceOf(Date);
    expect(db.deal.update).toHaveBeenCalledWith({ where: { id: 4 }, data: { position: 0 } });
  });

  it("keeps permanent delete for super admins", async () => {
    db.deal.findFirst.mockResolvedValue({ id: 1, stage: "new" });
    db.deal.findMany.mockResolvedValue([]);
    db.deal.delete.mockResolvedValue({});

    const admin = await request(app).delete("/api/crm/deals/1?permanent=true").set(as(FAKE_ADMIN));
    const superAdmin = await request(app).delete("/api/crm/deals/1?permanent=true").set(as(FAKE_SUPER_ADMIN));

    expect(admin.status).toBe(403);
    expect(superAdmin.status).toBe(200);
    expect(db.deal.delete).toHaveBeenCalledTimes(1);
  });

  it("restores a deal on top of its column", async () => {
    db.deal.findFirst.mockResolvedValue({ id: 1, stage: "won" });
    db.deal.updateMany.mockResolvedValue({ count: 1 });
    db.deal.update.mockResolvedValue(dealRow({ stage: "won" }));

    const res = await request(app).post("/api/crm/deals/1/restore").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(db.deal.update.mock.calls[0][0].data).toEqual({ deletedAt: null, position: 0 });
  });
});
