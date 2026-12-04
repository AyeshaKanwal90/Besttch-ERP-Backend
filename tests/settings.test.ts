import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("GET /api/settings/business", () => {
  it("returns the defaults when nothing is stored", async () => {
    const res = await request(app).get("/api/settings/business").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      currency: "USD",
      currencySymbol: "$",
      taxRate: 0,
      paymentTermsDays: 30,
      companyName: "BestTech Solutions LLC",
      companyAddress: "",
      companyEmail: "",
      companyPhone: "",
      invoicePrefix: "INV",
      lowStockDefault: 5,
      logoUrl: null,
    });
  });

  it("merges stored values over the defaults and lets staff read them", async () => {
    db.setting.findUnique.mockResolvedValue({ key: "business", value: { taxRate: 8.25, companyPhone: "+1 555" } });

    const res = await request(app).get("/api/settings/business").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ taxRate: 8.25, paymentTermsDays: 30, companyPhone: "+1 555" });
  });

  it("answers 403 to clients", async () => {
    const res = await request(app).get("/api/settings/business").set(as(FAKE_CLIENT));
    expect(res.status).toBe(403);
  });
});

describe("PATCH /api/settings/business", () => {
  it("updates only the fields sent", async () => {
    db.setting.findUnique.mockResolvedValue({ key: "business", value: { companyName: "Acme IT" } });
    db.setting.upsert.mockResolvedValue({});

    const res = await request(app)
      .patch("/api/settings/business")
      .set(as(FAKE_ADMIN))
      .send({ taxRate: 8.25, paymentTermsDays: 14, currency: "USD" });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ currency: "USD", taxRate: 8.25, paymentTermsDays: 14, companyName: "Acme IT" });
    const call = db.setting.upsert.mock.calls[0][0];
    expect(call.update.value).toMatchObject({ taxRate: 8.25, paymentTermsDays: 14, companyName: "Acme IT" });
    expect(call.update.value).toMatchObject({ currency: "USD" });
    expect(call.update.value).not.toHaveProperty("currencySymbol");
    expect(call.update.updatedById).toBe(FAKE_ADMIN.id);
  });

  it("validates the ranges, the prefix and the currency list", async () => {
    const res = await request(app)
      .patch("/api/settings/business")
      .set(as(FAKE_SUPER_ADMIN))
      .send({ taxRate: 101, paymentTermsDays: 400, currency: "JPY", companyEmail: "nope", invoicePrefix: "IN-V", lowStockDefault: 100001 });

    expect(res.status).toBe(422);
    expect(Object.keys(res.body.errors).sort()).toEqual([
      "companyEmail",
      "currency",
      "invoicePrefix",
      "lowStockDefault",
      "paymentTermsDays",
      "taxRate",
    ]);
    expect(res.body.errors.currency[0]).toBe("Currency must be one of USD, EUR, GBP, CAD, AUD, AED, PKR, INR");
    expect(db.setting.upsert).not.toHaveBeenCalled();
  });

  it.each(["I", "ABCDEFGHIJK", "INV 1", ""])("refuses the invoice prefix %p", async (invoicePrefix) => {
    const res = await request(app).patch("/api/settings/business").set(as(FAKE_ADMIN)).send({ invoicePrefix });
    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("invoicePrefix");
  });

  it("stores the currency, an uppercased prefix and the low-stock default, and audits the change", async () => {
    db.setting.upsert.mockResolvedValue({});

    const res = await request(app)
      .patch("/api/settings/business")
      .set(as(FAKE_ADMIN))
      .send({ currency: "EUR", invoicePrefix: " bt26 ", lowStockDefault: 12, logoUrl: "http://evil/x.png", currencySymbol: "x" });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ currency: "EUR", currencySymbol: "€", invoicePrefix: "BT26", lowStockDefault: 12, logoUrl: null });
    const value = db.setting.upsert.mock.calls[0][0].update.value;
    expect(value).toMatchObject({ currency: "EUR", invoicePrefix: "BT26", lowStockDefault: 12, logoUrl: null });
    expect(value).not.toHaveProperty("currencySymbol");
    expect(db.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "settings.business_updated",
        actorId: FAKE_ADMIN.id,
        actorEmail: FAKE_ADMIN.email,
        entityType: "settings",
        meta: {
          before: { currency: "USD", invoicePrefix: "INV", lowStockDefault: 5 },
          after: { currency: "EUR", invoicePrefix: "BT26", lowStockDefault: 12 },
        },
      }),
    });
  });

  it("writes no audit entry when nothing changed", async () => {
    db.setting.upsert.mockResolvedValue({});
    const res = await request(app).patch("/api/settings/business").set(as(FAKE_ADMIN)).send({ currency: "USD" });
    expect(res.status).toBe(200);
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it("is refused for staff and clients", async () => {
    const staff = await request(app).patch("/api/settings/business").set(as(FAKE_STAFF)).send({ taxRate: 1 });
    const client = await request(app).patch("/api/settings/business").set(as(FAKE_CLIENT)).send({ taxRate: 1 });
    expect([staff.status, client.status]).toEqual([403, 403]);
  });
});

describe("/api/settings/system", () => {
  it("answers 403 to admins on every system endpoint", async () => {
    const get = await request(app).get("/api/settings/system").set(as(FAKE_ADMIN));
    const patch = await request(app).patch("/api/settings/system").set(as(FAKE_ADMIN)).send({ portalInvitesEnabled: false });
    const test = await request(app).post("/api/settings/system/test-email").set(as(FAKE_ADMIN)).send({ to: "a@b.co" });
    expect([get.status, patch.status, test.status]).toEqual([403, 403, 403]);
    expect(db.setting.upsert).not.toHaveBeenCalled();
  });

  it("returns the defaults and the environment's read-only values", async () => {
    const res = await request(app).get("/api/settings/system").set(as(FAKE_SUPER_ADMIN));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      mailFromName: "",
      mailFromEmail: "",
      supportEmail: "",
      portalInvitesEnabled: true,
      smtpConfigured: expect.any(Boolean),
      appUrl: expect.any(String),
    });
  });

  it("updates the fields sent, validates emails and audits the change", async () => {
    db.setting.upsert.mockResolvedValue({});

    const bad = await request(app).patch("/api/settings/system").set(as(FAKE_SUPER_ADMIN)).send({ mailFromEmail: "x", portalInvitesEnabled: "no" });
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.body.errors).sort()).toEqual(["mailFromEmail", "portalInvitesEnabled"]);

    const res = await request(app)
      .patch("/api/settings/system")
      .set(as(FAKE_SUPER_ADMIN))
      .send({ mailFromName: "Acme Billing", portalInvitesEnabled: false, smtpConfigured: true });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ mailFromName: "Acme Billing", portalInvitesEnabled: false });
    expect(db.setting.upsert.mock.calls[0][0].update.value).toEqual({
      mailFromName: "Acme Billing",
      mailFromEmail: "",
      supportEmail: "",
      portalInvitesEnabled: false,
    });
    expect(db.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: "settings.system_updated",
      meta: { before: { mailFromName: "", portalInvitesEnabled: true }, after: { mailFromName: "Acme Billing", portalInvitesEnabled: false } },
    });
  });

  it("sends a test email (logged without SMTP)", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await request(app).post("/api/settings/system/test-email").set(as(FAKE_SUPER_ADMIN)).send({ to: "ops@example.com" });
    const bad = await request(app).post("/api/settings/system/test-email").set(as(FAKE_SUPER_ADMIN)).send({ to: "nope" });
    log.mockRestore();

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ to: "ops@example.com" });
    expect(bad.status).toBe(422);
  });
});
