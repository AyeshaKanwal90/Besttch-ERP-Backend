import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { DEFAULT_ROLE_PERMISSIONS, SUPER_ADMIN_ONLY_PERMISSIONS } from "../src/constants/permissions";
import { audit } from "../src/services/audit.service";
import { FAKE_ADMIN, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

const ROW = {
  id: 7,
  at: new Date("2026-12-01T10:00:00.000Z"),
  actor: { id: 1, name: "Super", email: "admin@besttech.com" },
  actorEmail: "admin@besttech.com",
  action: "invoice.issued",
  entityType: "invoice",
  entityId: "12",
  summary: "Issued invoice INV-2026-0001",
  meta: { number: "INV-2026-0001", from: "draft", to: "sent" },
  ip: "127.0.0.1",
};

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.auditLog.count.mockResolvedValue(1);
  db.auditLog.findMany.mockResolvedValue([ROW]);
});

describe("audit.view", () => {
  it("is super admin only", () => {
    expect(SUPER_ADMIN_ONLY_PERMISSIONS).toContain("audit.view");
    expect(DEFAULT_ROLE_PERMISSIONS.admin).not.toContain("audit.view");
  });
});

describe("GET /api/audit-logs", () => {
  it("lists entries newest first, 25 per page by default", async () => {
    const res = await request(app).get("/api/audit-logs").set(as(FAKE_SUPER_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ ...ROW, at: ROW.at.toISOString() }]);
    expect(res.body.meta).toEqual({ current_page: 1, per_page: 25, total: 1, last_page: 1 });
    const args = db.auditLog.findMany.mock.calls[0][0];
    expect(args.orderBy).toEqual([{ at: "desc" }, { id: "desc" }]);
    expect(args.take).toBe(25);
  });

  it("applies every filter", async () => {
    const res = await request(app)
      .get("/api/audit-logs")
      .query({ actorId: 3, action: "invoice.", entityType: "invoice", entityId: "12", from: "2026-12-01", to: "2026-12-02", search: "INV", page: 2, per_page: 10 })
      .set(as(FAKE_SUPER_ADMIN));

    expect(res.status).toBe(200);
    const args = db.auditLog.findMany.mock.calls[0][0];
    expect(args.where.AND).toEqual([
      { actorId: 3 },
      { action: { startsWith: "invoice." } },
      { entityType: "invoice" },
      { entityId: "12" },
      { at: { gte: new Date("2026-12-01"), lt: new Date("2026-12-03") } },
      {
        OR: [
          { summary: { contains: "INV", mode: "insensitive" } },
          { actorEmail: { contains: "INV", mode: "insensitive" } },
        ],
      },
    ]);
    expect(args.skip).toBe(10);
    expect(args.take).toBe(10);
  });

  it("matches an action without a trailing dot exactly", async () => {
    await request(app).get("/api/audit-logs?action=invoice.issued").set(as(FAKE_SUPER_ADMIN));
    expect(db.auditLog.findMany.mock.calls[0][0].where.AND[1]).toEqual({ action: "invoice.issued" });
  });

  it("refuses bad filters and more than 100 per page", async () => {
    const res = await request(app).get("/api/audit-logs?per_page=101&from=nope").set(as(FAKE_SUPER_ADMIN));
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.errors).sort()).toEqual(["from", "per_page"]);
  });

  it("answers 403 to admins and staff", async () => {
    const admin = await request(app).get("/api/audit-logs").set(as(FAKE_ADMIN));
    const staff = await request(app).get("/api/audit-logs").set(as(FAKE_STAFF));
    const actions = await request(app).get("/api/audit-logs/actions").set(as(FAKE_ADMIN));
    expect([admin.status, staff.status, actions.status]).toEqual([403, 403, 403]);
    expect(db.auditLog.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/audit-logs/actions", () => {
  it("returns each action with its count", async () => {
    db.auditLog.groupBy.mockResolvedValue([
      { action: "invoice.issued", _count: { _all: 3 } },
      { action: "user.created", _count: { _all: 1 } },
    ]);

    const res = await request(app).get("/api/audit-logs/actions").set(as(FAKE_SUPER_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { action: "invoice.issued", count: 3 },
      { action: "user.created", count: 1 },
    ]);
  });
});

describe("audit()", () => {
  it("records the system as actor for jobs", async () => {
    await audit(prisma, null, { action: "invoice.marked_overdue", entityType: "invoice", entityId: 5, summary: "Overdue", meta: { number: "INV-1" } });

    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorId: null, actorEmail: "system", entityId: "5", meta: { number: "INV-1" }, ip: null }),
    });
  });

  it("looks up the email of a user id outside a request", async () => {
    await audit(prisma, 3, { action: "user.updated", entityType: "user", summary: "x" });
    expect(db.auditLog.create.mock.calls[0][0].data).toMatchObject({ actorId: 3, actorEmail: "staff@besttech.com" });
  });

  it("never fails the caller outside a transaction", async () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    db.auditLog.create.mockRejectedValue(new Error("db down"));

    await expect(audit(prisma, null, { action: "user.created", entityType: "user", summary: "x" })).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("propagates errors inside a transaction so the change rolls back", async () => {
    const tx = { auditLog: { create: jest.fn().mockRejectedValue(new Error("db down")) }, user: db.user };
    await expect(audit(tx as never, null, { action: "user.created", entityType: "user", summary: "x" })).rejects.toThrow("db down");
  });
});
