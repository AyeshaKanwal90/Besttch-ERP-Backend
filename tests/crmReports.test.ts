import request from "supertest";
import { Prisma } from "@prisma/client";

jest.mock("../src/config/prisma", () => {
  const mock = require("./helpers/crm").crmPrismaMock();
  // The dashboard also counts these.
  for (const model of ["role", "product", "warehouse"]) mock.prisma[model] = { count: jest.fn().mockResolvedValue(0) };
  return mock;
});

// The ERP block has its own tests (tests/accounts.test.ts).
jest.mock("../src/services/accounts.service", () => ({ getDashboardStats: jest.fn().mockResolvedValue(null) }));
// So is the logistics block (tests/shipmentDashboard.test.ts).
jest.mock("../src/services/shipmentReports.service", () => ({ getDashboardStats: jest.fn().mockResolvedValue(null) }));
// And the support block (tests/supportDashboard.test.ts).
jest.mock("../src/services/supportTickets.service", () => ({ getSupportStats: jest.fn().mockResolvedValue(null) }));

jest.mock("../src/services/inventoryReports.service", () => ({
  countLowStockProducts: jest.fn().mockResolvedValue(0),
  countOutOfStockProducts: jest.fn().mockResolvedValue(0),
  getStockValue: jest.fn().mockResolvedValue({ units: 0, value: "0.00" }),
}));

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetCrmMocks } from "./helpers/crm";

const app = createApp();
const db = prisma as unknown as MockPrisma;

const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetCrmMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("GET /api/crm/reports/summary", () => {
  function reportData() {
    db.lead.groupBy
      .mockResolvedValueOnce([
        { source: "website", _count: { _all: 3 } },
        { source: "referral", _count: { _all: 1 } },
      ])
      .mockResolvedValueOnce([
        { status: "new", _count: { _all: 2 } },
        { status: "won", _count: { _all: 2 } },
      ]);
    db.lead.count.mockResolvedValueOnce(4).mockResolvedValueOnce(1);
    db.deal.groupBy.mockResolvedValue([
      { stage: "new", _count: { _all: 2 }, _sum: { value: new Prisma.Decimal("1000.10") } },
      { stage: "qualified", _count: { _all: 1 }, _sum: { value: new Prisma.Decimal("500.20") } },
      { stage: "won", _count: { _all: 3 }, _sum: { value: new Prisma.Decimal(9000) } },
      { stage: "lost", _count: { _all: 1 }, _sum: { value: new Prisma.Decimal(200) } },
    ]);
  }

  it("summarises every lead and deal for admins", async () => {
    reportData();

    const res = await request(app).get("/api/crm/reports/summary").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.scope).toBe("all");
    expect(data.leadsBySource).toEqual([
      { source: "website", count: 3 },
      { source: "referral", count: 1 },
      { source: "phone", count: 0 },
      { source: "email", count: 0 },
      { source: "social", count: 0 },
      { source: "other", count: 0 },
    ]);
    expect(data.leadsByStatus.map((s: { status: string }) => s.status)).toEqual(["new", "contacted", "qualified", "won", "lost"]);
    expect(data.conversion).toEqual({ total: 4, converted: 1, rate: 0.25 });
    expect(data.pipeline).toEqual({
      openValue: 1500.3,
      openCount: 3,
      byStage: [
        { stage: "new", count: 2, value: 1000.1 },
        { stage: "contacted", count: 0, value: 0 },
        { stage: "qualified", count: 1, value: 500.2 },
        { stage: "won", count: 3, value: 9000 },
        { stage: "lost", count: 1, value: 200 },
      ],
    });
    expect(data.wonLost).toEqual({ won: 3, lost: 1, wonValue: 9000, lostValue: 200, winRate: 0.75 });
    expect(db.lead.groupBy.mock.calls[0][0].where).toEqual({ deletedAt: null });
  });

  it("limits staff to their own leads and deals", async () => {
    reportData();

    const res = await request(app).get("/api/crm/reports/summary?from=2026-11-01&to=2026-11-30").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data.scope).toBe("mine");
    const where = db.deal.groupBy.mock.calls[0][0].where;
    expect(where).toEqual({
      deletedAt: null,
      assignedToId: FAKE_STAFF.id,
      createdAt: { gte: new Date("2026-11-01"), lt: new Date("2026-12-01") },
    });
  });

  it("reports zero rates when there is nothing yet", async () => {
    db.lead.groupBy.mockResolvedValue([]);
    db.lead.count.mockResolvedValue(0);
    db.deal.groupBy.mockResolvedValue([]);

    const res = await request(app).get("/api/crm/reports/summary").set(as(FAKE_ADMIN));

    expect(res.body.data.conversion.rate).toBe(0);
    expect(res.body.data.wonLost.winRate).toBe(0);
    expect(res.body.data.pipeline.byStage).toHaveLength(5);
  });

  it("answers 403 to clients", async () => {
    const res = await request(app).get("/api/crm/reports/summary").set(as(FAKE_CLIENT));
    expect(res.status).toBe(403);
  });
});

describe("GET /api/dashboard/stats crm block", () => {
  function crmData() {
    db.user.count.mockResolvedValue(5);
    db.lead.count.mockResolvedValueOnce(4).mockResolvedValueOnce(2);
    db.deal.aggregate.mockResolvedValue({ _sum: { value: new Prisma.Decimal("1234.56") } });
    db.task.count.mockResolvedValueOnce(1).mockResolvedValueOnce(3);
  }

  it("adds CRM figures for admins", async () => {
    crmData();

    const res = await request(app).get("/api/dashboard/stats").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data.crm).toEqual({
      openLeads: 4,
      newLeadsThisWeek: 2,
      openDealValue: 1234.56,
      tasksDueToday: 1,
      overdueTasks: 3,
    });
    expect(db.lead.count.mock.calls[0][0].where.AND[0]).toEqual({ deletedAt: null });
  });

  it("scopes the figures to staff's own records", async () => {
    crmData();

    const res = await request(app).get("/api/dashboard/stats").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(db.lead.count.mock.calls[0][0].where.AND[0]).toEqual({ deletedAt: null, assignedToId: FAKE_STAFF.id });
    expect(db.deal.aggregate.mock.calls[0][0].where.AND[0]).toEqual({ deletedAt: null, assignedToId: FAKE_STAFF.id });
    expect(db.task.count.mock.calls[0][0].where.AND[0]).toEqual({ deletedAt: null, assignedToId: FAKE_STAFF.id });
  });

  it("is null for roles without CRM access", async () => {
    db.user.count.mockResolvedValue(5);
    db.rolePermission.findMany.mockResolvedValue([{ permission: { name: "dashboard.view" } }]);

    const res = await request(app).get("/api/dashboard/stats").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data.crm).toBeNull();
    expect(db.lead.count).not.toHaveBeenCalled();
  });
});
