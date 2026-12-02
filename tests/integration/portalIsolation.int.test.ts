import { api, prisma, resetDatabase, type TestUsers } from "./helpers";
import { buildTwoCompanies, makeClient, type CompanySide } from "./portalFixtures";

let users: TestUsers;
let a: CompanySide;
let b: CompanySide;

beforeAll(async () => {
  users = await resetDatabase();
  ({ a, b } = await buildTwoCompanies(users));
});

afterAll(async () => {
  await prisma.$disconnect();
});

/** Every portal endpoint that takes an id, for a given side's records. */
function idEndpoints(side: CompanySide): [string, "get" | "post", object?][] {
  return [
    [`/portal/invoices/${side.invoice}`, "get"],
    [`/portal/invoices/${side.invoice}/pdf`, "get"],
    [`/portal/invoices/${side.draftInvoice}`, "get"],
    [`/portal/invoices/${side.draftInvoice}/pdf`, "get"],
    [`/portal/orders/${side.order}`, "get"],
    [`/portal/orders/${side.draftOrder}`, "get"],
    [`/portal/shipments/${side.shipment}`, "get"],
    [`/portal/shipments/${side.shipment}/timeline`, "get"],
    [`/portal/tickets/${side.ticket}`, "get"],
    [`/portal/tickets/${side.ticket}/messages`, "post", { body: "Peeking" }],
  ];
}

const LISTS = ["/portal/invoices", "/portal/orders", "/portal/shipments", "/portal/tickets"];
const ALL_PATHS = ["/portal/me", "/portal/dashboard", ...LISTS];

describe("cross-company isolation", () => {
  it.each([
    ["A", () => a, () => b],
    ["B", () => b, () => a],
  ])("client %s gets 404 for every id of the other company", async (_label, mine, theirs) => {
    const client = api(mine().client);
    for (const [path, method, body] of idEndpoints(theirs())) {
      const res = method === "get" ? await client.get(path) : await client.post(path, body);
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
    // Nothing was written to the other company's ticket.
    expect(await prisma.supportMessage.count({ where: { ticketId: theirs().ticket } })).toBe(1);
  });

  it("hides the caller's own drafts as 404 and shows the rest", async () => {
    const client = api(a.client);
    expect((await client.get(`/portal/invoices/${a.draftInvoice}`)).status).toBe(404);
    expect((await client.get(`/portal/invoices/${a.draftInvoice}/pdf`)).status).toBe(404);
    expect((await client.get(`/portal/orders/${a.draftOrder}`)).status).toBe(404);

    for (const [path, method, body] of idEndpoints(a).filter(([path]) => !path.includes(`/${a.draftInvoice}`) && !path.includes(`/${a.draftOrder}`))) {
      const res = method === "get" ? await client.get(path) : await client.post(path, body);
      expect({ path, status: res.status }).toEqual({ path, status: method === "get" ? 200 : 201 });
    }
  });

  it.each([
    ["A", () => a],
    ["B", () => b],
  ])("lists only client %s's company records", async (_label, mine) => {
    const client = api(mine().client);
    const expected: Record<string, number[]> = {
      "/portal/invoices": [mine().invoice],
      "/portal/orders": [mine().order],
      "/portal/shipments": [mine().shipment],
      "/portal/tickets": [mine().ticket],
    };
    for (const path of LISTS) {
      const res = await client.get(path);
      expect(res.status).toBe(200);
      expect({ path, ids: res.body.data.map((row: { id: number }) => row.id) }).toEqual({ path, ids: expected[path] });
    }

    const dashboard = (await client.get("/portal/dashboard")).body.data;
    expect(dashboard.company.id).toBe(mine().companyId);
    expect(dashboard.recentInvoices.map((row: { id: number }) => row.id)).toEqual([mine().invoice]);
    expect(dashboard.recentOrders.map((row: { id: number }) => row.id)).toEqual([mine().order]);
    expect(dashboard.activeShipments.map((row: { id: number }) => row.id)).toEqual([mine().shipment]);
    expect(dashboard.openRequests.recent.map((row: { id: number }) => row.id)).toEqual([mine().ticket]);
    expect(dashboard.balance).toEqual({ outstanding: 100, overdue: 0, overdueCount: 0 });

    const me = (await client.get("/portal/me")).body.data;
    expect(me.company.id).toBe(mine().companyId);
  });

  it("ignores company ids sent by the client", async () => {
    const res = await api(a.client).get(`/portal/invoices?companyId=${b.companyId}`);
    expect(res.body.data.map((row: { id: number }) => row.id)).toEqual([a.invoice]);
    const ticket = await api(a.client).post("/portal/tickets", { subject: "Sneaky", message: "Hi", companyId: b.companyId });
    expect(ticket.status).toBe(201);
    expect(ticket.body.data.company.id).toBe(a.companyId);
  });

  it("shows portal shipments with their order id", async () => {
    const res = await api(a.client).get(`/portal/shipments/${a.shipment}`);
    expect(res.body.data.order).toEqual({ id: a.order, orderNumber: expect.stringMatching(/^ORD-/) });
  });
});

describe("unlinked clients and internal users", () => {
  it("answers 403 PORTAL_NOT_LINKED everywhere except /portal/me for a client with no link", async () => {
    const unlinked = await makeClient("unlinked@test.local");
    const client = api(unlinked.cookie);

    const me = await client.get("/portal/me");
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ contact: null, company: null });

    const paths = [...ALL_PATHS.filter((path) => path !== "/portal/me"), ...idEndpoints(a).map(([path]) => path)];
    for (const path of paths) {
      const res = await client.get(path);
      expect({ path, status: res.status, code: res.body.errors?.portal }).toEqual({ path, status: 403, code: ["PORTAL_NOT_LINKED"] });
    }
    expect((await client.post("/portal/tickets", { subject: "Hi", message: "Hi" })).status).toBe(403);
  });

  it("treats a client whose contact has no company as not linked", async () => {
    const orphan = await makeClient("orphan@test.local");
    await prisma.contact.create({ data: { firstName: "Orphan", userId: orphan.id } });
    const res = await api(orphan.cookie).get("/portal/invoices");
    expect(res.status).toBe(403);
    expect((await api(orphan.cookie).get("/portal/me")).body.data).toMatchObject({ contact: { firstName: "Orphan" }, company: null });
  });

  it.each(["superAdmin", "admin", "staff"] as const)("refuses %s on every portal endpoint", async (role) => {
    const client = api(users[role]);
    for (const path of [...ALL_PATHS, ...idEndpoints(a).map(([path]) => path)]) {
      const res = await client.get(path);
      expect({ path, status: res.status, message: res.body.message }).toEqual({ path, status: 403, message: "The client portal is for client accounts" });
    }
    expect((await client.patch("/portal/me", { name: "Someone" })).status).toBe(403);
  });
});
