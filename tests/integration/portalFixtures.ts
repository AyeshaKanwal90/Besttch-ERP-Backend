import bcrypt from "bcryptjs";
import { makeAuthCookie } from "../helpers/authToken";
import { api, prisma, type TestUsers } from "./helpers";
import { addStock, advance, buildWorld, makeOrder, makeShipment, type World } from "./logisticsFixtures";

/** Fixtures for the client portal integration tests. */

export interface CompanySide {
  companyId: number;
  contactId: number;
  client: string;
  clientId: number;
  invoice: number;
  draftInvoice: number;
  order: number;
  draftOrder: number;
  shipment: number;
  ticket: number;
}

async function expectStatus(res: { status: number; body: unknown }, status: number) {
  if (res.status !== status) throw new Error(`Expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
}

/** A client-role user with a session cookie. */
export async function makeClient(email: string) {
  const role = await prisma.role.findUniqueOrThrow({ where: { name: "client" } });
  const user = await prisma.user.create({
    data: { name: email.split("@")[0], email, password: await bcrypt.hash("Password@123", 4), roleId: role.id },
  });
  return { id: user.id, cookie: makeAuthCookie({ id: user.id, email, roleId: role.id, roleName: "client", tokenVersion: 0 }) };
}

/** An issued invoice and a draft invoice for the company, through the API. */
async function invoices(users: TestUsers, companyId: number) {
  const admin = api(users.admin);
  const make = async () => {
    const res = await admin.post("/invoices", { companyId, lines: [{ description: "Consulting", quantity: 2, unitPrice: 50 }] });
    await expectStatus(res, 201);
    return res.body.data.id as number;
  };
  const issued = await make();
  await expectStatus(await admin.post(`/invoices/${issued}/issue`), 200);
  return { invoice: issued, draftInvoice: await make() };
}

/** One company's records: linked client, invoices, orders, a shipped shipment and a ticket. */
async function side(users: TestUsers, world: World, companyId: number, client: { id: number; cookie: string }, name: string): Promise<CompanySide> {
  const contact = await prisma.contact.create({ data: { firstName: name, companyId, userId: client.id } });
  const { invoice, draftInvoice } = await invoices(users, companyId);
  const order = await makeOrder(users, world, { companyId, quantity: 1 });
  const draftOrder = await makeOrder(users, world, { companyId, quantity: 1, status: "draft" });
  const shipment = await makeShipment(users, order);
  await advance(users, shipment.id, "shipped");
  const ticket = await api(client.cookie).post("/portal/tickets", { subject: `Question from ${name}`, message: "Hello" });
  await expectStatus(ticket, 201);
  return {
    companyId,
    contactId: contact.id,
    client: client.cookie,
    clientId: client.id,
    invoice,
    draftInvoice,
    order,
    draftOrder,
    shipment: shipment.id,
    ticket: ticket.body.data.id,
  };
}

/** Two companies, each with its own linked client and records. Side A uses the default test client. */
export async function buildTwoCompanies(users: TestUsers) {
  const world = await buildWorld();
  await addStock(world, 6);
  const other = await makeClient("other.client@test.local");
  const a = await side(users, world, world.companyId, { id: users.ids.client, cookie: users.client }, "Noah");
  const b = await side(users, world, world.otherCompanyId, other, "Fatima");
  return { world, a, b };
}
