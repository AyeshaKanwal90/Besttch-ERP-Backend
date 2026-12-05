import request from "supertest";

jest.mock("../src/config/prisma", () => {
  const mock = require("./helpers/crm").crmPrismaMock();
  mock.prisma.role = { findUnique: jest.fn() };
  mock.prisma.passwordResetToken = { updateMany: jest.fn(), create: jest.fn() };
  mock.prisma.setting = { findUnique: jest.fn() };
  return mock;
});
jest.mock("../src/services/mail.service", () => ({ sendMail: jest.fn() }));

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { sendMail } from "../src/services/mail.service";
import { INVITE_TOKEN_TTL_MS } from "../src/services/passwordReset.service";
import { FAKE_ADMIN, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { companyRow, contactRow, MockPrisma, resetCrmMocks, userRef } from "./helpers/crm";

const app = createApp();
const db = prisma as unknown as MockPrisma & {
  role: Record<string, jest.Mock>;
  passwordResetToken: Record<string, jest.Mock>;
  setting: Record<string, jest.Mock>;
};
const mail = sendMail as jest.Mock;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

const CONTACT = { id: 9, firstName: "Noah", lastName: "Williams", email: "noah@initech.test", phone: "+1-555", userId: null, company: { id: 3, name: "Initech", deletedAt: null } };
const CLIENT_USER = { id: 40, status: "active", deletedAt: null, role: { name: "client" }, contact: null };

beforeEach(() => {
  resetCrmMocks(db);
  db.role.findUnique.mockReset();
  db.passwordResetToken.updateMany.mockReset().mockResolvedValue({ count: 0 });
  db.passwordResetToken.create.mockReset().mockResolvedValue({});
  mail.mockReset().mockResolvedValue(undefined);
  // No settings stored: invitations on, default company name.
  db.setting.findUnique.mockReset().mockResolvedValue(null);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.contact.findFirst.mockResolvedValue(CONTACT);
  db.contact.findUniqueOrThrow.mockResolvedValue(contactRow({ id: 9, user: userRef(40, "Noah Williams") }));
});

/** findUnique answers sessions by id and invite lookups by email. */
function usersByEmail(byEmail: Record<string, unknown>) {
  const sessions = db.user.findUnique.getMockImplementation()!;
  db.user.findUnique.mockImplementation(async (args: { where: { id?: number; email?: string } }) =>
    args.where.email !== undefined ? (byEmail[args.where.email] ?? null) : sessions(args)
  );
}

describe("POST /api/crm/contacts/:id/portal-user", () => {
  it("invites: creates a client user from the contact, links it and emails a 72-hour link", async () => {
    usersByEmail({});
    db.role.findUnique.mockResolvedValue({ id: 4 });
    db.user.create.mockResolvedValue({ id: 40 });
    db.user.findUniqueOrThrow.mockResolvedValue({ id: 40, name: "Noah Williams", email: "noah@initech.test" });
    const before = Date.now();

    const res = await request(app).post("/api/crm/contacts/9/portal-user").set(as(FAKE_ADMIN)).send({ invite: true });

    expect(res.status).toBe(200);
    expect(res.body.data.user).toEqual(userRef(40, "Noah Williams"));
    expect(db.user.create.mock.calls[0][0].data).toMatchObject({ name: "Noah Williams", email: "noah@initech.test", roleId: 4, status: "active", phone: "+1-555" });
    expect(db.contact.update).toHaveBeenCalledWith({ where: { id: 9 }, data: { userId: 40 } });
    const expiresAt = db.passwordResetToken.create.mock.calls[0][0].data.expiresAt.getTime();
    expect(expiresAt - before).toBeGreaterThanOrEqual(INVITE_TOKEN_TTL_MS - 1000);
    expect(expiresAt - before).toBeLessThanOrEqual(INVITE_TOKEN_TTL_MS + 5000);
    expect(mail).toHaveBeenCalledTimes(1);
    expect(mail.mock.calls[0][0]).toMatchObject({ to: "noah@initech.test", subject: "You're invited to the BestTech Solutions LLC client portal" });
    expect(mail.mock.calls[0][0].text).toMatch(/\/reset-password\?token=[^\s&]+&invite=1/);
  });

  it("links an existing unlinked client user without an email", async () => {
    db.user.findFirst.mockResolvedValue(CLIENT_USER);

    const res = await request(app).post("/api/crm/contacts/9/portal-user").set(as(FAKE_ADMIN)).send({ userId: 40 });

    expect(res.status).toBe(200);
    expect(db.contact.update).toHaveBeenCalledWith({ where: { id: 9 }, data: { userId: 40 } });
    expect(mail).not.toHaveBeenCalled();
  });

  it("refuses staff users, users linked elsewhere and inactive users", async () => {
    for (const [user, message] of [
      [{ ...CLIENT_USER, role: { name: "staff" } }, "Only client users can log in to the portal"],
      [{ ...CLIENT_USER, contact: { id: 2 } }, "This user is already linked to another contact"],
      [{ ...CLIENT_USER, status: "inactive" }, "This user is inactive. Activate it on the Users page first"],
    ] as const) {
      db.user.findFirst.mockResolvedValueOnce(user);
      const res = await request(app).post("/api/crm/contacts/9/portal-user").set(as(FAKE_ADMIN)).send({ userId: 40 });
      expect(res.status).toBe(422);
      expect(res.body.errors.userId).toEqual([message]);
    }
    expect(db.contact.update).not.toHaveBeenCalled();
  });

  it("refuses an invite email that belongs to a staff account", async () => {
    usersByEmail({ "diego@besttech.com": { ...CLIENT_USER, role: { name: "staff" } } });

    const res = await request(app).post("/api/crm/contacts/9/portal-user").set(as(FAKE_ADMIN)).send({ invite: true, email: "Diego@BestTech.com" });

    expect(res.status).toBe(422);
    expect(res.body.errors.email).toEqual(["This email belongs to a staff or admin account"]);
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("needs the contact to belong to a company", async () => {
    db.contact.findFirst.mockResolvedValue({ ...CONTACT, company: null });

    const res = await request(app).post("/api/crm/contacts/9/portal-user").set(as(FAKE_ADMIN)).send({ invite: true });

    expect(res.status).toBe(422);
    expect(res.body.errors.companyId).toBeDefined();
  });

  it("answers 409 when the contact already has another portal user", async () => {
    db.contact.findFirst.mockResolvedValue({ ...CONTACT, userId: 41 });
    usersByEmail({});

    const res = await request(app).post("/api/crm/contacts/9/portal-user").set(as(FAKE_ADMIN)).send({ userId: 40 });

    expect(res.status).toBe(409);
  });

  it("validates the body and checks permissions", async () => {
    const empty = await request(app).post("/api/crm/contacts/9/portal-user").set(as(FAKE_ADMIN)).send({});
    expect(empty.status).toBe(422);
    expect(empty.body.errors.userId).toBeDefined();

    const staff = await request(app).post("/api/crm/contacts/9/portal-user").set(as(FAKE_STAFF)).send({ invite: true });
    expect(staff.status).toBe(403);
  });

  it("answers 404 for an unknown contact", async () => {
    db.contact.findFirst.mockResolvedValue(null);
    const res = await request(app).post("/api/crm/contacts/99/portal-user").set(as(FAKE_ADMIN)).send({ invite: true });
    expect(res.status).toBe(404);
  });
});

describe("resend and unlink", () => {
  it("re-sends the invitation to the linked user", async () => {
    db.contact.findFirst.mockResolvedValue({ ...CONTACT, userId: 40 });
    db.user.findFirst.mockResolvedValue({ ...CLIENT_USER, contact: { id: 9 } });
    db.user.findUniqueOrThrow.mockResolvedValue({ id: 40, name: "Noah Williams", email: "noah@initech.test" });

    const res = await request(app).post("/api/crm/contacts/9/portal-user/resend").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.message).toBe("Invitation sent");
    expect(mail).toHaveBeenCalledTimes(1);
  });

  it("refuses to resend without a portal user", async () => {
    const res = await request(app).post("/api/crm/contacts/9/portal-user/resend").set(as(FAKE_ADMIN));
    expect(res.status).toBe(422);
  });

  it("unlinks without touching the user", async () => {
    db.contact.findFirst.mockResolvedValue({ ...CONTACT, userId: 40 });
    db.contact.findUniqueOrThrow.mockResolvedValue(contactRow({ id: 9, user: null }));

    const res = await request(app).delete("/api/crm/contacts/9/portal-user").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data.user).toBeNull();
    expect(db.contact.update).toHaveBeenCalledWith({ where: { id: 9 }, data: { userId: null } });
    expect(db.user.update).not.toHaveBeenCalled();
    expect((await request(app).delete("/api/crm/contacts/9/portal-user").set(as(FAKE_STAFF))).status).toBe(403);
  });
});

describe("portalInvitesEnabled = false", () => {
  beforeEach(() => {
    db.setting.findUnique.mockImplementation(async ({ where }: { where: { key: string } }) =>
      where.key === "system" ? { key: "system", value: { portalInvitesEnabled: false } } : null
    );
  });

  it("refuses invitations before creating anything", async () => {
    usersByEmail({});
    const res = await request(app).post("/api/crm/contacts/9/portal-user").set(as(FAKE_ADMIN)).send({ invite: true });

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Portal invitations are turned off");
    expect(db.user.create).not.toHaveBeenCalled();
    expect(db.contact.update).not.toHaveBeenCalled();
    expect(mail).not.toHaveBeenCalled();
  });

  it("refuses resends but still allows linking without an invitation", async () => {
    db.contact.findFirst.mockResolvedValueOnce({ ...CONTACT, userId: 40 });
    db.user.findFirst.mockResolvedValue({ ...CLIENT_USER, contact: { id: 9 } });
    const resend = await request(app).post("/api/crm/contacts/9/portal-user/resend").set(as(FAKE_ADMIN));
    expect(resend.status).toBe(422);
    expect(resend.body.message).toBe("Portal invitations are turned off");

    db.user.findFirst.mockResolvedValue(CLIENT_USER);
    const link = await request(app).post("/api/crm/contacts/9/portal-user").set(as(FAKE_ADMIN)).send({ userId: 40 });
    expect(link.status).toBe(200);
    expect(mail).not.toHaveBeenCalled();
  });
});

describe("portal user lists", () => {
  it("lists active client users not linked to a contact", async () => {
    db.user.findMany.mockResolvedValue([userRef(40)]);

    const res = await request(app).get("/api/crm/portal-users/available").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([userRef(40)]);
    expect(db.user.findMany.mock.calls[0][0].where).toEqual({ deletedAt: null, status: "active", role: { name: "client" }, contact: { is: null } });
    expect((await request(app).get("/api/crm/portal-users/available").set(as(FAKE_STAFF))).status).toBe(403);
  });

  it("adds portalUsers to the company detail", async () => {
    const lastLoginAt = new Date("2026-11-30T09:00:00.000Z");
    db.company.findFirst.mockResolvedValue(companyRow());
    db.deal.findMany.mockResolvedValue([]);
    db.contact.findMany
      .mockResolvedValueOnce([contactRow()])
      .mockResolvedValueOnce([{ id: 9, firstName: "Noah", lastName: "Williams", user: { ...userRef(40, "Noah"), lastLoginAt } }]);

    const res = await request(app).get("/api/crm/companies/1").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data.portalUsers).toEqual([
      { contactId: 9, contactName: "Noah Williams", user: userRef(40, "Noah"), lastLoginAt: lastLoginAt.toISOString() },
    ]);
  });
});
