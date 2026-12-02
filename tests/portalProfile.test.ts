import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";
import { linkedContact, PORTAL_COMPANY_ID, useClientPermissionsWithout } from "./helpers/portal";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

const USER = { id: FAKE_CLIENT.id, name: "Noah Williams", email: FAKE_CLIENT.email, phone: "+1-555-0211" };
const COMPANY = { id: PORTAL_COMPANY_ID, name: "Initech", email: "hello@initech.test", phone: null, address: null, website: null };

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.user.findUniqueOrThrow.mockResolvedValue(USER);
  db.contact.findFirst.mockResolvedValue(linkedContact());
  db.company.findUnique.mockResolvedValue(COMPANY);
});

describe("GET /api/portal/me", () => {
  it("returns the account, contact, company and portal permissions", async () => {
    const res = await request(app).get("/api/portal/me").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      user: USER,
      contact: { id: 9, firstName: "Noah", lastName: "Williams", phone: "+1-555-0211", jobTitle: "Office Manager" },
      company: COMPANY,
      permissions: { invoices: true, downloadInvoices: true, orders: true, shipments: true, support: true, account: true, profile: true },
    });
    expect(db.company.findUnique.mock.calls[0][0].where).toEqual({ id: PORTAL_COMPANY_ID });
  });

  it("works for a client that isn't linked yet", async () => {
    db.contact.findFirst.mockResolvedValue(null);

    const res = await request(app).get("/api/portal/me").set(as(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ contact: null, company: null });
    expect(db.company.findUnique).not.toHaveBeenCalled();
  });

  it("shows the contact but no company when the contact has none", async () => {
    db.contact.findFirst.mockResolvedValue(linkedContact({ companyId: null, company: null }));
    const res = await request(app).get("/api/portal/me").set(as(FAKE_CLIENT));
    expect(res.body.data.contact).toMatchObject({ id: 9 });
    expect(res.body.data.company).toBeNull();
  });

  it("reflects revoked permissions", async () => {
    useClientPermissionsWithout(db.rolePermission.findMany, "invoices.download.own", "orders.view.own");
    const res = await request(app).get("/api/portal/me").set(as(FAKE_CLIENT));
    expect(res.body.data.permissions).toMatchObject({ downloadInvoices: false, orders: false, invoices: true });
  });

  it("is for client accounts only", async () => {
    const res = await request(app).get("/api/portal/me").set(as(FAKE_ADMIN));
    expect(res.status).toBe(403);
    expect(res.body.message).toBe("The client portal is for client accounts");
  });
});

describe("PATCH /api/portal/me", () => {
  it("updates the account and the linked contact, ignoring email", async () => {
    const res = await request(app)
      .patch("/api/portal/me")
      .set(as(FAKE_CLIENT))
      .send({ name: "Noah W.", phone: "", email: "new@evil.test", contact: { jobTitle: "Head of IT", lastName: "W." } });

    expect(res.status).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: FAKE_CLIENT.id }, data: { name: "Noah W.", phone: null } });
    expect(db.contact.update).toHaveBeenCalledWith({ where: { id: 9 }, data: { jobTitle: "Head of IT", lastName: "W." } });
  });

  it("refuses contact fields without a linked contact", async () => {
    db.contact.findFirst.mockResolvedValue(null);
    const res = await request(app).patch("/api/portal/me").set(as(FAKE_CLIENT)).send({ contact: { firstName: "Noah" } });
    expect(res.status).toBe(422);
    expect(res.body.errors.contact).toBeDefined();
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it("validates the fields", async () => {
    const res = await request(app).patch("/api/portal/me").set(as(FAKE_CLIENT)).send({ name: "N", contact: { firstName: "" } });
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.errors)).toEqual(expect.arrayContaining(["name", "contact.firstName"]));
  });

  it("needs profile.update.own", async () => {
    useClientPermissionsWithout(db.rolePermission.findMany, "profile.update.own");
    expect((await request(app).patch("/api/portal/me").set(as(FAKE_CLIENT)).send({ name: "Noah" })).status).toBe(403);
  });
});
