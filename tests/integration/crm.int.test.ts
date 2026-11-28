import bcrypt from "bcryptjs";
import request from "supertest";
import { makeAuthCookie } from "../helpers/authToken";
import { api, app, prisma, resetDatabase, type TestUsers } from "./helpers";

let users: TestUsers;

beforeEach(async () => {
  users = await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function created<T = { id: number }>(res: request.Response): Promise<T> {
  if (res.status !== 201) throw new Error(`Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}

const createLead = (body: object) => api(users.admin).post("/crm/leads", body).then((res) => created(res));
const createDeal = (body: object) => api(users.admin).post("/crm/deals", body).then((res) => created(res));

/** A second staff member, to check one staff user can't see another's records. */
async function otherStaff() {
  const role = await prisma.role.findUniqueOrThrow({ where: { name: "staff" } });
  const user = await prisma.user.create({
    data: { name: "Other Staff", email: "other.staff@test.local", password: await bcrypt.hash("x", 4), roleId: role.id },
  });
  return {
    id: user.id,
    cookie: makeAuthCookie({ id: user.id, email: user.email, roleId: role.id, roleName: "staff", tokenVersion: 0 }),
  };
}

async function column(stage: string) {
  const deals = await prisma.deal.findMany({ where: { stage: stage as never, deletedAt: null }, orderBy: { position: "asc" } });
  return deals.map((d) => [d.id, d.position]);
}

describe("lead conversion", () => {
  it("creates the contact and deal, reuses the company by name and refuses a second convert", async () => {
    const company = await created(await api(users.admin).post("/crm/companies", { name: "acme corp" }));
    const existing = await createDeal({ title: "Already qualified", stage: "qualified" });
    const lead = await createLead({
      name: "Sam  Carter Jr",
      email: "sam@acme.test",
      phone: "+1 555 0100",
      companyName: "Acme Corp",
      service: "Website",
      assignedToId: users.ids.staff,
    });

    const res = await api(users.staff).post(`/crm/leads/${lead.id}/convert`, { dealValue: 2500 });

    expect(res.status).toBe(200);
    const { contact, deal } = res.body.data;
    expect(res.body.data.company).toEqual({ id: company.id, name: "acme corp" });
    expect(contact).toMatchObject({
      firstName: "Sam",
      lastName: "Carter Jr",
      email: "sam@acme.test",
      phone: "+1 555 0100",
      company: { id: company.id },
      owner: { id: users.ids.staff },
    });
    expect(deal).toMatchObject({
      title: "Acme Corp - Website",
      value: 2500,
      stage: "qualified",
      position: 0,
      company: { id: company.id },
      contact: { id: contact.id },
      lead: { id: lead.id },
      assignedTo: { id: users.ids.staff },
    });
    expect(res.body.data.lead).toMatchObject({
      status: "qualified",
      convertedContact: { id: contact.id, fullName: "Sam Carter Jr" },
      convertedDeal: { id: deal.id },
    });
    expect(res.body.data.lead.convertedAt).not.toBeNull();
    expect(await prisma.company.count()).toBe(1);
    expect(await column("qualified")).toEqual([
      [deal.id, 0],
      [existing.id, 1],
    ]);

    const again = await api(users.staff).post(`/crm/leads/${lead.id}/convert`, {});
    expect(again.status).toBe(409);
    expect(await prisma.contact.count()).toBe(1);
    expect(await prisma.deal.count()).toBe(2);

    // The contact's timeline includes the lead's activities.
    const timeline = await api(users.staff).get(`/crm/activities?contactId=${contact.id}`);
    expect(timeline.status).toBe(200);
    expect(timeline.body.data).toContainEqual(
      expect.objectContaining({ type: "status_change", meta: { from: "new", to: "qualified" }, link: expect.objectContaining({ type: "lead", id: lead.id }) })
    );
  });

  it("creates a company when none matches and skips the deal when asked", async () => {
    const lead = await createLead({ name: "Mia", companyName: "Globex" });

    const res = await api(users.admin).post(`/crm/leads/${lead.id}/convert`, { createDeal: false });

    expect(res.status).toBe(200);
    expect(res.body.data.deal).toBeNull();
    expect(res.body.data.company).toMatchObject({ name: "Globex" });
    expect(res.body.data.contact).toMatchObject({ firstName: "Mia", lastName: null, owner: { id: users.ids.admin } });
    expect(res.body.data.lead.convertedDeal).toBeNull();
    expect(await prisma.deal.count()).toBe(0);
  });

  it("refuses to convert a lost lead", async () => {
    const lead = await createLead({ name: "Lost cause", status: "lost", lostReason: "No budget" });

    const res = await api(users.admin).post(`/crm/leads/${lead.id}/convert`, {});

    expect(res.status).toBe(422);
    expect(await prisma.contact.count()).toBe(0);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).convertedAt).toBeNull();
  });

  it("lets only one of two concurrent converts win", async () => {
    const lead = await createLead({ name: "Race", companyName: "Racers" });

    const results = await Promise.all([
      api(users.admin).post(`/crm/leads/${lead.id}/convert`, {}),
      api(users.admin).post(`/crm/leads/${lead.id}/convert`, {}),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await prisma.contact.count()).toBe(1);
    expect(await prisma.deal.count()).toBe(1);
  });
});

describe("deal moves", () => {
  it("renumbers both columns, sets and clears closedAt and logs stage changes", async () => {
    const d1 = await createDeal({ title: "One", assignedToId: users.ids.staff });
    const d2 = await createDeal({ title: "Two" });
    const d3 = await createDeal({ title: "Three" });
    const c1 = await createDeal({ title: "Contacted", stage: "contacted" });
    expect(await column("new")).toEqual([
      [d3.id, 0],
      [d2.id, 1],
      [d1.id, 2],
    ]);

    const moved = await api(users.admin).post(`/crm/deals/${d2.id}/move`, { stage: "contacted", position: 1 });
    expect(moved.status).toBe(200);
    expect(moved.body.data).toMatchObject({ stage: "contacted", position: 1, closedAt: null });
    expect(await column("new")).toEqual([
      [d3.id, 0],
      [d1.id, 1],
    ]);
    expect(await column("contacted")).toEqual([
      [c1.id, 0],
      [d2.id, 1],
    ]);

    const won = await api(users.admin).post(`/crm/deals/${d3.id}/move`, { stage: "won" });
    expect(won.body.data.closedAt).not.toBeNull();
    expect(await column("new")).toEqual([[d1.id, 0]]);

    const activities = await prisma.activity.findMany({ where: { dealId: d3.id } });
    expect(activities).toHaveLength(1);
    expect(activities[0]).toMatchObject({ type: "status_change", meta: { from: "new", to: "won" } });

    const noReason = await api(users.staff).post(`/crm/deals/${d1.id}/move`, { stage: "lost" });
    expect(noReason.status).toBe(422);
    expect(noReason.body.errors).toHaveProperty("lostReason");

    const lost = await api(users.staff).post(`/crm/deals/${d1.id}/move`, { stage: "lost", lostReason: "Went elsewhere" });
    expect(lost.status).toBe(200);
    expect(lost.body.data).toMatchObject({ stage: "lost", lostReason: "Went elsewhere" });
    expect(lost.body.data.closedAt).not.toBeNull();

    const reopened = await api(users.admin).post(`/crm/deals/${d1.id}/move`, { stage: "qualified" });
    expect(reopened.body.data).toMatchObject({ stage: "qualified", closedAt: null, lostReason: null });

    // Reordering inside a column writes no activity.
    const before = await prisma.activity.count({ where: { dealId: c1.id } });
    const reorder = await api(users.admin).post(`/crm/deals/${c1.id}/move`, { stage: "contacted", position: 5 });
    expect(reorder.body.data.position).toBe(1);
    expect(await column("contacted")).toEqual([
      [d2.id, 0],
      [c1.id, 1],
    ]);
    expect(await prisma.activity.count({ where: { dealId: c1.id } })).toBe(before);

    // Staff can only move deals assigned to them.
    expect((await api(users.staff).post(`/crm/deals/${d2.id}/move`, { stage: "new" })).status).toBe(404);
  });

  it("shows every stage on the board in pipeline order", async () => {
    const deal = await createDeal({ title: "Board", value: 199.99, stage: "qualified" });

    const res = await api(users.admin).get("/crm/deals/board");

    expect(res.status).toBe(200);
    expect(res.body.data.stages.map((s: { stage: string }) => s.stage)).toEqual(["new", "contacted", "qualified", "won", "lost"]);
    expect(res.body.data.stages[2]).toMatchObject({ count: 1, totalValue: 199.99, deals: [expect.objectContaining({ id: deal.id })] });
  });
});

describe("staff scoping", () => {
  it("shows staff only their own records and hides the rest", async () => {
    const other = await otherStaff();
    const company = await created(await api(users.admin).post("/crm/companies", { name: "Shared Co" }));
    const hiddenCompany = await created(await api(users.admin).post("/crm/companies", { name: "Hidden Co" }));

    const mine = await created(
      await api(users.admin).post("/crm/contacts", { firstName: "Mine", ownerId: users.ids.staff, companyId: company.id })
    );
    const theirs = await created(await api(users.admin).post("/crm/contacts", { firstName: "Theirs", ownerId: other.id }));
    const myLead = await createLead({ name: "My lead", assignedToId: users.ids.staff });
    const theirLead = await createLead({ name: "Their lead", assignedToId: other.id });
    const myDeal = await createDeal({ title: "My deal", assignedToId: users.ids.staff });
    const theirDeal = await createDeal({ title: "Their deal", assignedToId: other.id, companyId: hiddenCompany.id });
    const myTask = await created(await api(users.admin).post("/crm/tasks", { title: "My task", assignedToId: users.ids.staff }));
    const theirTask = await created(await api(users.admin).post("/crm/tasks", { title: "Their task", assignedToId: other.id }));

    const staff = api(users.staff);
    const ids = (res: request.Response) => res.body.data.map((row: { id: number }) => row.id);

    expect(ids(await staff.get("/crm/contacts"))).toEqual([mine.id]);
    expect(ids(await staff.get("/crm/leads"))).toEqual([myLead.id]);
    expect(ids(await staff.get("/crm/deals"))).toEqual([myDeal.id]);
    expect(ids(await staff.get("/crm/tasks"))).toEqual([myTask.id]);
    expect(ids(await staff.get("/crm/companies"))).toEqual([company.id]);
    const board = (await staff.get("/crm/deals/board")).body.data.stages;
    expect(board.flatMap((s: { deals: { id: number }[] }) => s.deals.map((d) => d.id))).toEqual([myDeal.id]);

    // Admins see everything.
    expect(ids(await api(users.admin).get("/crm/contacts")).sort()).toEqual([mine.id, theirs.id].sort());

    // Out-of-scope ids look like they don't exist.
    expect((await staff.get(`/crm/contacts/${theirs.id}`)).status).toBe(404);
    expect((await staff.get(`/crm/leads/${theirLead.id}`)).status).toBe(404);
    expect((await staff.get(`/crm/deals/${theirDeal.id}`)).status).toBe(404);
    expect((await staff.get(`/crm/companies/${hiddenCompany.id}`)).status).toBe(404);
    expect((await staff.patch(`/crm/tasks/${theirTask.id}`, { status: "done" })).status).toBe(404);
    expect((await staff.patch(`/crm/leads/${theirLead.id}`, { status: "contacted" })).status).toBe(404);
    expect((await staff.get(`/crm/activities?dealId=${theirDeal.id}`)).status).toBe(404);
    expect((await staff.post("/crm/activities", { type: "note", body: "Hi", contactId: theirs.id })).status).toBe(404);
    expect((await staff.post("/crm/tasks", { title: "Snoop", leadId: theirLead.id })).status).toBe(404);

    // Contacts: notes only.
    expect((await staff.patch(`/crm/contacts/${mine.id}`, { email: "new@mine.test" })).status).toBe(403);
    const notes = await staff.patch(`/crm/contacts/${mine.id}`, { notes: "Prefers mornings" });
    expect(notes.status).toBe(200);
    expect(notes.body.data.notes).toBe("Prefers mornings");

    // Tasks: can't reassign; can complete their own.
    expect((await staff.patch(`/crm/tasks/${myTask.id}`, { assignedToId: other.id })).status).toBe(403);
    const done = await staff.patch(`/crm/tasks/${myTask.id}`, { status: "done" });
    expect(done.status).toBe(200);
    expect(done.body.data.completedAt).not.toBeNull();

    // Companies are read-only for staff.
    expect((await staff.post("/crm/companies", { name: "Nope" })).status).toBe(403);
    expect((await staff.patch(`/crm/companies/${company.id}`, { name: "Nope" })).status).toBe(403);

    // Staff create tasks for themselves on records they can see.
    const ownTask = await staff.post("/crm/tasks", { title: "Follow up", leadId: myLead.id });
    expect(ownTask.status).toBe(201);
    expect(ownTask.body.data.assignedTo.id).toBe(users.ids.staff);
    expect((await staff.post("/crm/tasks", { title: "For them", assignedToId: other.id })).status).toBe(403);

    // Company detail only lists what staff can see.
    const detail = await staff.get(`/crm/companies/${company.id}`);
    expect(detail.body.data.contacts.map((c: { id: number }) => c.id)).toEqual([mine.id]);
  });

  it("gives clients 403 everywhere in the CRM", async () => {
    const client = api(users.client);
    const calls = [
      client.get("/crm/assignees"),
      client.get("/crm/companies"),
      client.post("/crm/companies", { name: "X" }),
      client.get("/crm/companies/1"),
      client.patch("/crm/companies/1", {}),
      client.delete("/crm/companies/1"),
      client.post("/crm/companies/1/restore"),
      client.get("/crm/contacts"),
      client.post("/crm/contacts", { firstName: "X" }),
      client.get("/crm/contacts/1"),
      client.patch("/crm/contacts/1", {}),
      client.delete("/crm/contacts/1"),
      client.get("/crm/leads"),
      client.post("/crm/leads", { name: "X" }),
      client.get("/crm/leads/1"),
      client.patch("/crm/leads/1", {}),
      client.post("/crm/leads/1/convert", {}),
      client.delete("/crm/leads/1"),
      client.get("/crm/deals"),
      client.get("/crm/deals/board"),
      client.post("/crm/deals", { title: "X" }),
      client.get("/crm/deals/1"),
      client.patch("/crm/deals/1", {}),
      client.post("/crm/deals/1/move", { stage: "won" }),
      client.delete("/crm/deals/1"),
      client.get("/crm/tasks"),
      client.post("/crm/tasks", { title: "X" }),
      client.patch("/crm/tasks/1", {}),
      client.delete("/crm/tasks/1"),
      client.get("/crm/activities"),
      client.post("/crm/activities", { type: "note", body: "X", leadId: 1 }),
      client.get("/crm/reports/summary"),
    ];

    const statuses = (await Promise.all(calls)).map((res) => res.status);

    expect(statuses.every((status) => status === 403)).toBe(true);
    const stats = await client.get("/dashboard/stats");
    expect(stats.status).toBe(403);
  });
});

describe("public lead form", () => {
  it("stores a website lead without a login", async () => {
    const res = await request(app)
      .post("/api/crm/leads/public")
      .send({ name: "Web Visitor", email: "visitor@example.test", service: "IT support", message: "Call me", status: "won" });

    expect(res.status).toBe(201);
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: res.body.data.id } });
    expect(lead).toMatchObject({ name: "Web Visitor", source: "website", status: "new", service: "IT support", assignedToId: null });
  });

  it("stores nothing when the honeypot is filled in", async () => {
    const res = await request(app)
      .post("/api/crm/leads/public")
      .send({ name: "Bot", email: "bot@example.test", website: "https://spam.example" });

    expect(res.status).toBe(201);
    expect(await prisma.lead.count()).toBe(0);
  });

  it("validates the form", async () => {
    const res = await request(app).post("/api/crm/leads/public").send({ name: "", email: "not-an-email" });

    expect(res.status).toBe(422);
    expect(res.body.errors).toHaveProperty("name");
    expect(res.body.errors).toHaveProperty("email");
    expect(await prisma.lead.count()).toBe(0);
  });
});

describe("archiving", () => {
  it("hides archived records, restores them and deletes them for good", async () => {
    const lead = await createLead({ name: "Archive me" });
    await api(users.admin).post("/crm/activities", { type: "note", body: "First call", leadId: lead.id });

    expect((await api(users.admin).delete(`/crm/leads/${lead.id}`)).status).toBe(200);
    expect((await api(users.admin).get(`/crm/leads/${lead.id}`)).status).toBe(404);
    expect((await api(users.admin).get("/crm/leads")).body.data).toEqual([]);
    const archived = await api(users.admin).get("/crm/leads?archived=true");
    expect(archived.body.data).toEqual([expect.objectContaining({ id: lead.id, deletedAt: expect.any(String) })]);

    const restored = await api(users.admin).post(`/crm/leads/${lead.id}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.body.data.deletedAt).toBeNull();

    expect((await api(users.admin).delete(`/crm/leads/${lead.id}?permanent=true`)).status).toBe(403);
    expect((await api(users.superAdmin).delete(`/crm/leads/${lead.id}?permanent=true`)).status).toBe(200);
    expect(await prisma.lead.count()).toBe(0);
    expect(await prisma.activity.count()).toBe(0);
  });

  it("refuses to archive a company with live contacts", async () => {
    const company = await created(await api(users.admin).post("/crm/companies", { name: "Busy" }));
    const contact = await created(await api(users.admin).post("/crm/contacts", { firstName: "Busy", companyId: company.id }));

    expect((await api(users.admin).delete(`/crm/companies/${company.id}`)).status).toBe(422);

    await api(users.admin).delete(`/crm/contacts/${contact.id}`);
    expect((await api(users.superAdmin).delete(`/crm/companies/${company.id}?permanent=true`)).status).toBe(200);
    expect((await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } })).companyId).toBeNull();
  });
});
