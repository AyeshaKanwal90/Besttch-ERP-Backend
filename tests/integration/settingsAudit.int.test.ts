import request from "supertest";
import { audit } from "../../src/services/audit.service";
import { api, createProduct, createWarehouse, prisma, resetDatabase, type TestUsers } from "./helpers";

let users: TestUsers;
let company: { id: number };
let contact: { id: number };

async function created<T = { id: number }>(res: request.Response): Promise<T> {
  if (res.status !== 201) throw new Error(`Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}

const draftInvoice = (body: Record<string, unknown> = {}) =>
  api(users.admin)
    .post("/invoices", { companyId: company.id, contactId: contact.id, lines: [{ description: "Consulting", quantity: 1, unitPrice: 100 }], ...body })
    .then((res) => created<{ id: number; currency: string }>(res));

async function issuedInvoice(body: Record<string, unknown> = {}) {
  const invoice = await draftInvoice(body);
  const res = await api(users.admin).post(`/invoices/${invoice.id}/issue`);
  expect(res.status).toBe(200);
  return res.body.data as { id: number; number: string; currency: string };
}

const entries = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { id: "asc" } });

beforeEach(async () => {
  users = await resetDatabase();
  company = await created(await api(users.admin).post("/crm/companies", { name: "Northwind", email: "office@northwind.test" }));
  contact = await created(
    await api(users.admin).post("/crm/contacts", { firstName: "Maria", lastName: "Lopez", email: "maria@northwind.test", companyId: company.id })
  );
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("(a) audited actions write their entry", () => {
  it("role permissions: added and removed names", async () => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: "staff" } });
    const current = (await api(users.superAdmin).get(`/roles/${role.id}/permissions`)).body.data.permissions as string[];
    const next = [...current.filter((name) => name !== "support.reply"), "orders.manage"];

    const res = await api(users.superAdmin).put(`/roles/${role.id}/permissions`, { permissions: next });

    expect(res.status).toBe(200);
    const [entry] = await entries("role.permissions_updated");
    expect(entry).toMatchObject({
      actorId: users.ids.superAdmin,
      actorEmail: "superadmin@test.local",
      entityType: "role",
      entityId: String(role.id),
      meta: { roleId: role.id, roleName: "staff", added: ["orders.manage"], removed: ["support.reply"] },
    });
    expect(entry.ip).toBeTruthy();
  });

  it("user permanent delete: email and role, kept after the row is gone", async () => {
    const res = await api(users.superAdmin).delete(`/users/${users.ids.staff}?permanent=true`);

    expect(res.status).toBe(204);
    expect(await prisma.user.findUnique({ where: { id: users.ids.staff } })).toBeNull();
    const [entry] = await entries("user.deleted_permanent");
    expect(entry).toMatchObject({
      actorId: users.ids.superAdmin,
      entityType: "user",
      entityId: String(users.ids.staff),
      meta: { email: "staff@test.local", role: "staff" },
    });
  });

  it("invoice issue and payment", async () => {
    const invoice = await issuedInvoice();
    const paid = await api(users.admin).post(`/invoices/${invoice.id}/payments`, { amount: 40, method: "card", reference: "R-1" });
    expect(paid.status).toBe(201);

    const [issued] = await entries("invoice.issued");
    expect(issued).toMatchObject({
      actorId: users.ids.admin,
      entityType: "invoice",
      entityId: String(invoice.id),
      meta: { number: invoice.number, from: "draft", to: "sent" },
    });
    const [payment] = await entries("invoice.payment_recorded");
    expect(payment).toMatchObject({
      actorId: users.ids.admin,
      entityId: String(invoice.id),
      meta: { number: invoice.number, amount: 40, method: "card", reference: "R-1" },
    });
  });

  it("stock adjustment approval", async () => {
    const warehouse = await createWarehouse(users.admin, "MAIN");
    const product = await createProduct(users.admin);
    const submitted = await api(users.staff).post("/stock-adjustments", {
      type: "receive",
      reason: "Delivery PO-7",
      lines: [{ productId: product.id, warehouseId: warehouse.id, quantity: 2 }],
    });
    expect(submitted.status).toBe(201);
    expect(await entries("stock_adjustment.approved")).toHaveLength(0);

    const approved = await api(users.admin).post(`/stock-adjustments/${submitted.body.data.id}/approve`);

    expect(approved.status).toBe(200);
    const [entry] = await entries("stock_adjustment.approved");
    expect(entry).toMatchObject({
      actorId: users.ids.admin,
      entityType: "stock_adjustment",
      entityId: String(submitted.body.data.id),
      meta: { type: "receive", reason: "Delivery PO-7", lines: [{ productId: product.id, warehouseId: warehouse.id, quantity: 2 }] },
    });
  });

  it("portal invite", async () => {
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    const res = await api(users.admin).post(`/crm/contacts/${contact.id}/portal-user`, { invite: true });
    log.mockRestore();

    expect(res.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "maria@northwind.test" } });
    const [entry] = await entries("portal.invited");
    expect(entry).toMatchObject({
      actorId: users.ids.admin,
      entityType: "contact",
      entityId: String(contact.id),
      meta: { contactId: contact.id, userId: user.id, email: "maria@northwind.test" },
    });
  });

  it("the overdue job is recorded with no actor", async () => {
    const invoice = await issuedInvoice({ issueDate: "2026-01-01", dueDate: "2026-01-02" });
    const { markOverdueInvoices } = await import("../../src/jobs/overdueInvoices");
    expect(await markOverdueInvoices()).toBe(1);

    const [entry] = await entries("invoice.marked_overdue");
    expect(entry).toMatchObject({ actorId: null, actorEmail: "system", meta: { number: invoice.number, from: "sent", to: "overdue" } });
  });

  it("a rolled-back change writes no entry", async () => {
    const empty = await draftInvoice({ lines: [] });
    const failed = await api(users.admin).post(`/invoices/${empty.id}/issue`);
    expect(failed.status).toBe(422);

    await expect(
      prisma.$transaction(async (tx) => {
        await audit(tx, users.ids.admin, { action: "invoice.issued", entityType: "invoice", entityId: 999, summary: "x" });
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");

    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("is listed for super admins only, filtered by action prefix", async () => {
    await issuedInvoice();
    await api(users.admin).patch("/settings/business", { taxRate: 5 });

    const all = await api(users.superAdmin).get("/audit-logs");
    const invoices = await api(users.superAdmin).get("/audit-logs?action=invoice.");
    const actions = await api(users.superAdmin).get("/audit-logs/actions");
    const admin = await api(users.admin).get("/audit-logs");

    expect(all.body.data.map((e: { action: string }) => e.action)).toEqual(["settings.business_updated", "invoice.issued"]);
    expect(all.body.data[0].actor).toEqual({ id: users.ids.admin, name: "Test admin", email: "admin@test.local" });
    expect(invoices.body.data.map((e: { action: string }) => e.action)).toEqual(["invoice.issued"]);
    expect(actions.body.data).toEqual([
      { action: "invoice.issued", count: 1 },
      { action: "settings.business_updated", count: 1 },
    ]);
    expect(admin.status).toBe(403);
  });
});

describe("(b) invoice prefix", () => {
  it("starts a new sequence for a new prefix and leaves issued numbers alone", async () => {
    const first = await issuedInvoice({ issueDate: "2026-03-01" });
    const second = await issuedInvoice({ issueDate: "2026-03-02" });
    expect([first.number, second.number]).toEqual(["INV-2026-0001", "INV-2026-0002"]);

    const changed = await api(users.admin).patch("/settings/business", { invoicePrefix: "bt" });
    expect(changed.body.data.invoicePrefix).toBe("BT");

    const third = await issuedInvoice({ issueDate: "2026-03-03" });
    expect(third.number).toBe("BT-2026-0001");
    const old = await prisma.invoice.findMany({ where: { id: { in: [first.id, second.id] } }, orderBy: { id: "asc" } });
    expect(old.map((i) => i.number)).toEqual(["INV-2026-0001", "INV-2026-0002"]);

    // Back to INV: that sequence carries on where it stopped.
    await api(users.admin).patch("/settings/business", { invoicePrefix: "INV" });
    expect((await issuedInvoice({ issueDate: "2026-03-04" })).number).toBe("INV-2026-0003");

    const [entry] = await entries("settings.business_updated");
    expect(entry.meta).toEqual({ before: { invoicePrefix: "INV" }, after: { invoicePrefix: "BT" } });
  });
});

describe("(c) currency", () => {
  it("applies to new invoices only", async () => {
    const before = await issuedInvoice();
    expect(before.currency).toBe("USD");

    const res = await api(users.admin).patch("/settings/business", { currency: "EUR" });
    expect(res.body.data).toMatchObject({ currency: "EUR", currencySymbol: "€" });

    const after = await draftInvoice();
    expect(after.currency).toBe("EUR");
    expect((await api(users.admin).get(`/invoices/${before.id}`)).body.data.currency).toBe("USD");

    const pdf = await api(users.admin).get(`/invoices/${after.id}/pdf`);
    expect(pdf.status).toBe(200);
  });
});

describe("(d) low-stock default", () => {
  it("is the reorder level of new products created without one", async () => {
    const defaulted = await createProduct(users.admin);
    await api(users.admin).patch("/settings/business", { lowStockDefault: 12 });
    const later = await createProduct(users.admin);
    const explicit = await createProduct(users.admin, { reorderLevel: 3 });

    const levels = await prisma.product.findMany({ where: { id: { in: [defaulted.id, later.id, explicit.id] } }, orderBy: { id: "asc" } });
    expect(levels.map((p) => p.reorderLevel)).toEqual([5, 12, 3]);
  });
});
