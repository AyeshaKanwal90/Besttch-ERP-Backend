import request from "supertest";
import { Prisma } from "@prisma/client";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks, userRef } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 4, 12, minutes));

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  for (const model of Object.keys(db)) {
    if (model.startsWith("$") || model === "rolePermission") continue;
    db[model].findMany.mockResolvedValue([]);
    db[model].count.mockResolvedValue(0);
  }
});

describe("GET /api/dashboard/system", () => {
  it.each([FAKE_ADMIN, FAKE_STAFF, FAKE_CLIENT])("is for super admins only (%#)", async (user) => {
    expect((await request(app).get("/api/dashboard/system").set(as(user))).status).toBe(403);
  });

  it("returns users by role, recent logins, failed logins, activity and counts", async () => {
    db.role.findMany.mockResolvedValue([
      { id: 1, name: "super_admin" },
      { id: 3, name: "staff" },
    ]);
    db.user.groupBy.mockResolvedValue([
      { roleId: 1, status: "active", _count: { _all: 1 } },
      { roleId: 3, status: "active", _count: { _all: 4 } },
      { roleId: 3, status: "inactive", _count: { _all: 2 } },
    ]);
    db.loginEvent.findMany.mockResolvedValue([
      { email: "ghost@x.test", success: false, ip: "1.2.3.4", at: at(5), user: null },
      { email: "admin@besttech.com", success: true, ip: "::1", at: at(1), user: { ...userRef(1, "Admin"), role: { name: "super_admin" } } },
    ]);
    db.loginEvent.count.mockResolvedValue(3);
    db.payment.findMany.mockResolvedValue([
      { id: 1, amount: new Prisma.Decimal("1250.5"), method: "bank_transfer", createdAt: at(10), recordedBy: userRef(2, "Admin"), invoice: { id: 7, number: "INV-2026-0007" } },
    ]);
    db.shipmentEvent.findMany.mockResolvedValue([
      { id: 1, type: "status_change", fromStatus: "packed", toStatus: "shipped", at: at(20), user: userRef(3), shipment: { id: 4, shipmentNumber: "SHP-2026-0004" } },
    ]);
    db.activity.findMany.mockResolvedValue([
      { id: 1, type: "call", createdAt: at(15), user: userRef(3), contact: null, company: null, lead: { id: 9, name: "Sam", deletedAt: null }, deal: null },
    ]);
    db.order.count.mockResolvedValue(12);
    db.supportTicket.count.mockResolvedValue(2);

    const res = await request(app).get("/api/dashboard/system").set(as(FAKE_SUPER_ADMIN));

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.usersByRole).toEqual([
      { role: "super_admin", total: 1, active: 1, inactive: 0 },
      { role: "staff", total: 6, active: 4, inactive: 2 },
    ]);
    expect(data.recentLogins[0]).toEqual({ user: null, email: "ghost@x.test", success: false, ip: "1.2.3.4", at: at(5).toISOString() });
    expect(data.recentLogins[1].user).toEqual({ ...userRef(1, "Admin"), role: "super_admin" });
    expect(data.failedLoginsLast24h).toBe(3);
    expect(data.activity.map((a: { type: string }) => a.type)).toEqual(["shipment", "crm", "payment"]);
    expect(data.activity[0]).toMatchObject({ summary: "SHP-2026-0004: packed -> shipped", link: "/dashboard/logistics/shipments/4" });
    expect(data.activity[1]).toMatchObject({ summary: "call logged on Sam", link: "/dashboard/crm/leads/9" });
    expect(data.activity[2]).toMatchObject({ summary: "Payment of $1,250.50 (bank transfer) on INV-2026-0007", link: "/dashboard/erp/invoices/7" });
    expect(data.counts).toMatchObject({ orders: 12, openTickets: 2 });

    expect(db.loginEvent.findMany.mock.calls[0][0].take).toBe(15);
    expect(db.loginEvent.count.mock.calls[0][0].where.success).toBe(false);
    expect(db.supportTicket.count.mock.calls[0][0].where).toEqual({ status: { not: "closed" } });
  });
});
