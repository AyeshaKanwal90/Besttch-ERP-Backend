import request from "supertest";
import * as mailService from "../../src/services/mail.service";
import { clearPermissionCache } from "../../src/services/permissions.service";
import { api, app, prisma, resetDatabase, type TestUsers } from "./helpers";
import { buildTwoCompanies, type CompanySide } from "./portalFixtures";

let users: TestUsers;
let a: CompanySide;
let mail: jest.SpyInstance;

beforeEach(async () => {
  // Fixture requests are made before the support inbox is set: their emails are skipped with a log line.
  jest.spyOn(console, "log").mockImplementation(() => undefined);
  users = await resetDatabase();
  ({ a } = await buildTwoCompanies(users));
  await prisma.setting.create({ data: { key: "business", value: { companyEmail: "support@besttech.test" } } });
  mail = jest.spyOn(mailService, "sendMail").mockResolvedValue(undefined);
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
  await prisma.$disconnect();
});

const mailsTo = (to: string) => mail.mock.calls.map(([message]) => message).filter((message) => message.to === to);

describe("ticket flow", () => {
  it("moves open -> answered -> open -> closed, refuses replies when closed and emails both sides", async () => {
    const client = api(a.client);
    const staff = api(users.staff);

    const created = await client.post("/portal/tickets", { subject: "Where is my parcel?", message: "It was due yesterday." });
    expect(created.status).toBe(201);
    const { id, ticketNumber } = created.body.data;
    expect(ticketNumber).toMatch(/^REQ-\d{4}-\d{4}$/);
    expect(created.body.data).toMatchObject({ status: "open", messageCount: 1, lastMessageFromClient: true });
    expect(mailsTo("support@besttech.test").at(-1)).toMatchObject({ subject: `[${ticketNumber}] Where is my parcel?` });

    const answered = await staff.post(`/support/tickets/${id}/messages`, { body: "It ships today." });
    expect(answered.status).toBe(201);
    expect(answered.body.data).toMatchObject({ status: "answered", messageCount: 2, lastMessageFromClient: false });
    expect(mailsTo("client@test.local").at(-1)).toMatchObject({ subject: `Re: [${ticketNumber}] Where is my parcel?` });
    expect(mailsTo("client@test.local").at(-1).text).toContain(`/client/support/${id}`);

    const portalView = await client.get(`/portal/tickets/${id}`);
    expect(portalView.body.data.messages[1].author).toEqual({ id: users.ids.staff, name: "Test staff" });

    const reopened = await client.post(`/portal/tickets/${id}/messages`, { body: "Thanks, tracking number?" });
    expect(reopened.status).toBe(201);
    expect(reopened.body.data.status).toBe("open");
    // The new request and this reply.
    expect(mailsTo("support@besttech.test")).toHaveLength(2);

    const closed = await staff.post(`/support/tickets/${id}/close`);
    expect(closed.body.data).toMatchObject({ status: "closed", closedBy: { id: users.ids.staff } });
    expect(closed.body.data.closedAt).not.toBeNull();

    const refused = await client.post(`/portal/tickets/${id}/messages`, { body: "One more thing" });
    expect(refused.status).toBe(422);
    expect(refused.body.message).toBe("This request is closed. Please open a new one.");
    const staffRefused = await staff.post(`/support/tickets/${id}/messages`, { body: "Hello" });
    expect(staffRefused.status).toBe(422);
    expect(staffRefused.body.message).toBe("Reopen the request first");

    const again = await staff.post(`/support/tickets/${id}/reopen`);
    expect(again.body.data).toMatchObject({ status: "open", closedAt: null, closedBy: null });

    const inbox = await api(users.admin).get(`/support/tickets?status=open&search=${ticketNumber}`);
    expect(inbox.body.data.map((row: { id: number }) => row.id)).toEqual([id]);
    const stats = await api(users.admin).get("/dashboard/stats");
    expect(stats.body.data.support).toEqual({ open: 3, answered: 0 });
    expect((await api(a.client).get("/support/tickets")).status).toBe(403);
  });
});

describe("invite, link and unlink", () => {
  async function contact(data: { email?: string; companyId?: number | null }) {
    return prisma.contact.create({ data: { firstName: "Ivy", lastName: "Invitee", ...data } });
  }

  it("invites a contact: creates and links a client user who can set a password and log in", async () => {
    const ivy = await contact({ email: "ivy@test.local", companyId: a.companyId });

    const res = await api(users.admin).post(`/crm/contacts/${ivy.id}/portal-user`, { invite: true });

    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ name: "Ivy Invitee", email: "ivy@test.local" });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "ivy@test.local" }, include: { role: true } });
    expect(user.role.name).toBe("client");

    const invite = mailsTo("ivy@test.local").at(-1);
    expect(invite.subject).toBe("You're invited to the BestTech Solutions LLC client portal");
    const token = decodeURIComponent(/reset-password\?token=([^&\s]+)&invite=1/.exec(invite.text)![1]);
    const record = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: user.id, usedAt: null } });
    expect(record.expiresAt.getTime() - Date.now()).toBeGreaterThan(71 * 60 * 60 * 1000);

    expect((await request(app).post("/api/auth/login").send({ email: "ivy@test.local", password: "Welcome@123" })).status).toBe(401);
    expect((await request(app).post("/api/auth/reset-password").send({ token, password: "Welcome@123" })).status).toBe(200);
    const login = await request(app).post("/api/auth/login").send({ email: "ivy@test.local", password: "Welcome@123" });
    expect(login.status).toBe(200);
    const cookie = (login.headers["set-cookie"] as unknown as string[])[0].split(";")[0];

    const me = await api(cookie).get("/portal/me");
    expect(me.body.data.company).toMatchObject({ id: a.companyId });
    expect((await api(cookie).get("/portal/invoices")).body.data.map((row: { id: number }) => row.id)).toEqual([a.invoice]);

    const detail = await api(users.admin).get(`/crm/companies/${a.companyId}`);
    expect(detail.body.data.portalUsers.map((row: { user: { email: string } }) => row.user.email)).toEqual(
      expect.arrayContaining(["ivy@test.local", "client@test.local"])
    );

    const resent = await api(users.admin).post(`/crm/contacts/${ivy.id}/portal-user/resend`);
    expect(resent.status).toBe(200);
    expect(mailsTo("ivy@test.local")).toHaveLength(2);

    const unlinked = await api(users.admin).delete(`/crm/contacts/${ivy.id}/portal-user`);
    expect(unlinked.body.data.user).toBeNull();
    expect(await prisma.user.count({ where: { email: "ivy@test.local", deletedAt: null } })).toBe(1);
    const available = await api(users.admin).get("/crm/portal-users/available");
    expect(available.body.data.map((row: { email: string }) => row.email)).toContain("ivy@test.local");
    const after = await api(cookie).get("/portal/invoices");
    expect(after.status).toBe(403);
    expect(after.body.errors.portal).toEqual(["PORTAL_NOT_LINKED"]);

    const relinked = await api(users.admin).post(`/crm/contacts/${ivy.id}/portal-user`, { userId: user.id });
    expect(relinked.body.data.user.id).toBe(user.id);
  });

  it("refuses staff users and contacts without a company", async () => {
    const ivy = await contact({ email: "ivy@test.local", companyId: a.companyId });
    const staffLink = await api(users.admin).post(`/crm/contacts/${ivy.id}/portal-user`, { userId: users.ids.staff });
    expect(staffLink.status).toBe(422);
    const staffEmail = await api(users.admin).post(`/crm/contacts/${ivy.id}/portal-user`, { invite: true, email: "staff@test.local" });
    expect(staffEmail.status).toBe(422);

    const loose = await contact({ email: "loose@test.local" });
    const noCompany = await api(users.admin).post(`/crm/contacts/${loose.id}/portal-user`, { invite: true });
    expect(noCompany.status).toBe(422);
    expect(await prisma.user.count({ where: { email: "loose@test.local" } })).toBe(0);
    expect(mail).not.toHaveBeenCalledWith(expect.objectContaining({ to: "loose@test.local" }));

    expect((await api(users.staff).post(`/crm/contacts/${ivy.id}/portal-user`, { invite: true })).status).toBe(403);
  });
});

describe("invoice downloads", () => {
  it("answers 403 for the PDF once invoices.download.own is revoked, while the invoice stays readable", async () => {
    const client = api(a.client);
    const pdf = await client.get(`/portal/invoices/${a.invoice}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");

    const role = await prisma.role.findUniqueOrThrow({ where: { name: "client" } });
    const permission = await prisma.permission.findUniqueOrThrow({ where: { name: "invoices.download.own" } });
    await prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } } });
    clearPermissionCache();

    expect((await client.get(`/portal/invoices/${a.invoice}/pdf`)).status).toBe(403);
    expect((await client.get(`/portal/invoices/${a.invoice}`)).status).toBe(200);
    expect((await client.get("/portal/me")).body.data.permissions.downloadInvoices).toBe(false);
  });
});
