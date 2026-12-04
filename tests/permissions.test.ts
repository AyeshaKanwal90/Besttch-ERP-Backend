import express from "express";
import request from "supertest";

jest.mock("../src/config/prisma", () => ({
  prisma: { rolePermission: { findMany: jest.fn() }, user: { findUnique: jest.fn() } },
}));

import { prisma } from "../src/config/prisma";
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_NAMES,
  PERMISSIONS,
  SUPER_ADMIN_ONLY_PERMISSIONS,
} from "../src/constants/permissions";
import { requireAnyPermission, requireAuth, requirePermission } from "../src/middleware/auth";
import { errorHandler } from "../src/middleware/errorHandler";
import { clearPermissionCache, getRolePermissions } from "../src/services/permissions.service";
import cookieParser from "cookie-parser";
import { FAKE_ADMIN, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";

const findMany = prisma.rolePermission.findMany as jest.Mock;

function rowsFor(names: readonly string[]) {
  return names.map((name) => ({ permission: { name } }));
}

beforeEach(() => {
  findMany.mockReset();
  clearPermissionCache();
  useValidSessions(prisma.user.findUnique as jest.Mock);
});

describe("default role permissions", () => {
  it("only uses permissions that exist in the catalogue", () => {
    for (const names of Object.values(DEFAULT_ROLE_PERMISSIONS)) {
      for (const name of names) expect(PERMISSION_NAMES).toContain(name);
    }
  });

  it("gives super admin everything", () => {
    expect([...DEFAULT_ROLE_PERMISSIONS.super_admin].sort()).toEqual([...PERMISSION_NAMES].sort());
  });

  it("keeps super-admin-only permissions away from every other role", () => {
    for (const role of ["admin", "staff", "client"]) {
      for (const name of SUPER_ADMIN_ONLY_PERMISSIONS) {
        expect(DEFAULT_ROLE_PERMISSIONS[role]).not.toContain(name);
      }
    }
  });

  it("follows the matrix for staff", () => {
    const staff = DEFAULT_ROLE_PERMISSIONS.staff;
    expect(staff).toEqual(expect.arrayContaining(["products.view", "items.update", "items.create"]));
    for (const name of ["products.create", "items.update_price", "users.view", "roles.view", "inventory_reports.view", "erp_reports.view"]) {
      expect(staff).not.toContain(name);
    }
  });

  it("gives staff the assigned-only CRM permissions", () => {
    const staff = DEFAULT_ROLE_PERMISSIONS.staff;
    expect(staff).toEqual(
      expect.arrayContaining([
        "crm.contacts.view.assigned",
        "crm.leads.manage.assigned",
        "crm.deals.view.assigned",
        "crm.deals.move.assigned",
        "crm.tasks.view.assigned",
        "crm.tasks.manage.assigned",
        "crm.activities.create",
      ])
    );
    for (const name of ["crm.contacts.view", "crm.deals.view", "crm.deals.manage", "crm.tasks.manage", "crm.delete_permanent"]) {
      expect(staff).not.toContain(name);
    }
  });

  it("gives admins every unscoped CRM permission except permanent delete", () => {
    const admin = DEFAULT_ROLE_PERMISSIONS.admin;
    expect(admin).toEqual(
      expect.arrayContaining(["crm.deals.view", "crm.tasks.view", "crm.tasks.manage", "crm.activities.create"])
    );
    expect(admin).not.toContain("crm.delete_permanent");
    expect(admin).not.toContain("crm.tasks.view.assigned");
  });

  it("gives clients no CRM access", () => {
    expect(DEFAULT_ROLE_PERMISSIONS.client.filter((name) => name.startsWith("crm."))).toEqual([]);
  });

  it("gives clients only their own records", () => {
    for (const name of DEFAULT_ROLE_PERMISSIONS.client) {
      expect(name).toMatch(/\.own$/);
    }
  });

  it("keeps invoice deletion for super admins only", () => {
    expect(SUPER_ADMIN_ONLY_PERMISSIONS).toContain("invoices.delete");
    expect(DEFAULT_ROLE_PERMISSIONS.admin).not.toContain("invoices.delete");
    expect(DEFAULT_ROLE_PERMISSIONS.admin).toEqual(
      expect.arrayContaining(["orders.view", "orders.manage", "orders.fulfil", "invoices.manage", "invoices.mark_paid", "accounts.view"])
    );
  });

  it("lets staff view and fulfil orders and read invoices, without financial writes", () => {
    const staff = DEFAULT_ROLE_PERMISSIONS.staff;
    expect(staff).toEqual(expect.arrayContaining(["orders.view", "orders.fulfil", "invoices.view.limited"]));
    for (const name of ["orders.manage", "invoices.view", "invoices.manage", "invoices.mark_paid", "invoices.delete", "accounts.view", "settings.business"]) {
      expect(staff).not.toContain(name);
    }
  });

  it("lets staff work only on assigned shipments, without creating or managing them", () => {
    const staff = DEFAULT_ROLE_PERMISSIONS.staff;
    expect(staff).toEqual(
      expect.arrayContaining(["shipments.view.assigned", "shipments.update_status", "fulfilment.view", "fulfilment.move", "shipment_reports.view.team"])
    );
    for (const name of ["shipments.view", "shipments.create", "shipments.manage", "shipment_reports.view"]) {
      expect(staff).not.toContain(name);
    }
    expect(DEFAULT_ROLE_PERMISSIONS.admin).toEqual(
      expect.arrayContaining(["shipments.view", "shipments.create", "shipments.manage", "shipments.update_status", "shipment_reports.view"])
    );
    expect(DEFAULT_ROLE_PERMISSIONS.client).toEqual(expect.arrayContaining(["shipments.view.own", "invoices.view.own", "accounts.view.own", "support.create.own"]));
  });

  it("gives clients the portal permissions and staff and admins the support inbox", () => {
    expect(DEFAULT_ROLE_PERMISSIONS.client).toEqual([
      "shipments.view.own",
      "invoices.view.own",
      "accounts.view.own",
      "support.create.own",
      "invoices.download.own",
      "orders.view.own",
      "profile.update.own",
    ]);
    for (const role of ["admin", "staff"] as const) {
      expect(DEFAULT_ROLE_PERMISSIONS[role]).toEqual(expect.arrayContaining(["support.view", "support.reply"]));
      expect(DEFAULT_ROLE_PERMISSIONS[role].filter((name) => name.endsWith(".own"))).toEqual([]);
    }
    expect(DEFAULT_ROLE_PERMISSIONS.client).not.toContain("support.view");
    const groups = new Map(PERMISSIONS.map((p) => [p.name, p.group]));
    expect(groups.get("orders.view.own")).toBe("Client portal");
    expect(groups.get("support.reply")).toBe("Support");
  });

  it("lets super admins and admins export financial data, but not staff or clients", () => {
    expect(PERMISSIONS.find((p) => p.name === "exports.financial")?.group).toBe("Reports");
    expect(SUPER_ADMIN_ONLY_PERMISSIONS).not.toContain("exports.financial");
    expect(DEFAULT_ROLE_PERMISSIONS.super_admin).toContain("exports.financial");
    expect(DEFAULT_ROLE_PERMISSIONS.admin).toContain("exports.financial");
    expect(DEFAULT_ROLE_PERMISSIONS.staff).not.toContain("exports.financial");
    expect(DEFAULT_ROLE_PERMISSIONS.client).not.toContain("exports.financial");
  });
});

describe("getRolePermissions", () => {
  it("returns every permission for super admin without hitting the database", async () => {
    const granted = await getRolePermissions("super_admin");

    expect(granted.size).toBe(PERMISSION_NAMES.length);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("caches per role until cleared", async () => {
    findMany.mockResolvedValue(rowsFor(["products.view"]));

    await getRolePermissions("staff");
    await getRolePermissions("staff");
    expect(findMany).toHaveBeenCalledTimes(1);

    clearPermissionCache("staff");
    await getRolePermissions("staff");
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});

describe("requirePermission", () => {
  const app = express();
  app.use(cookieParser());
  app.get("/guarded", requireAuth, requirePermission("products.create", "products.view"), (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);

  it("allows a role holding every listed permission", async () => {
    findMany.mockResolvedValue(rowsFor(["products.create", "products.view"]));

    const res = await request(app).get("/guarded").set("Cookie", makeAuthCookie(FAKE_ADMIN));

    expect(res.status).toBe(200);
  });

  it("rejects a role missing any of them", async () => {
    findMany.mockResolvedValue(rowsFor(["products.view"]));

    const res = await request(app).get("/guarded").set("Cookie", makeAuthCookie(FAKE_STAFF));

    expect(res.status).toBe(403);
  });

  it("always allows super admin", async () => {
    const res = await request(app).get("/guarded").set("Cookie", makeAuthCookie(FAKE_SUPER_ADMIN));

    expect(res.status).toBe(200);
  });

  it("passes database errors to the error handler", async () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    findMany.mockRejectedValue(new Error("db down"));

    const res = await request(app).get("/guarded").set("Cookie", makeAuthCookie(FAKE_STAFF));

    expect(res.status).toBe(500);
  });
});

describe("requireAnyPermission", () => {
  const app = express();
  app.use(cookieParser());
  app.get("/either", requireAuth, requireAnyPermission("crm.deals.view", "crm.deals.view.assigned"), (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);

  it("allows a role holding only one of the options", async () => {
    findMany.mockResolvedValue(rowsFor(["crm.deals.view.assigned"]));

    const res = await request(app).get("/either").set("Cookie", makeAuthCookie(FAKE_STAFF));

    expect(res.status).toBe(200);
  });

  it("rejects a role holding none of them", async () => {
    findMany.mockResolvedValue(rowsFor(["products.view"]));

    const res = await request(app).get("/either").set("Cookie", makeAuthCookie(FAKE_STAFF));

    expect(res.status).toBe(403);
  });
});
