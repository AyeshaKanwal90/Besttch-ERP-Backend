import request from "supertest";
import { nextNumber } from "../../src/services/numbering.service";
import { markOverdueInvoices } from "../../src/jobs/overdueInvoices";
import { api, createProduct, createWarehouse, prisma, resetDatabase, type TestUsers } from "./helpers";

let users: TestUsers;
let company: { id: number };
let contact: { id: number };
let main: { id: number };
let backup: { id: number };

async function created<T = { id: number }>(res: request.Response): Promise<T> {
  if (res.status !== 201) throw new Error(`Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}

async function receive(productId: number, warehouseId: number, quantity: number) {
  const res = await api(users.admin).post("/stock-adjustments", {
    type: "receive",
    reason: "Setup",
    lines: [{ productId, warehouseId, quantity }],
  });
  expect(res.status).toBe(201);
}

/** A product with `stock` units in the main warehouse. */
async function stockedProduct(stock: number, unitPrice = 100) {
  const product = await createProduct(users.admin, { unitPrice });
  if (stock) await receive(product.id, main.id, stock);
  return product;
}

const createOrder = (lines: { productId: number; quantity: number; unitPrice?: number }[]) =>
  api(users.admin).post("/orders", { companyId: company.id, contactId: contact.id, lines }).then((res) => created<{ id: number; orderNumber: string }>(res));

const draftInvoice = (body: Record<string, unknown> = {}) =>
  api(users.admin)
    .post("/invoices", { companyId: company.id, contactId: contact.id, lines: [{ description: "Consulting", quantity: 1, unitPrice: 100 }], ...body })
    .then((res) => created<{ id: number }>(res));

async function issuedInvoice(body: Record<string, unknown> = {}) {
  const invoice = await draftInvoice(body);
  const res = await api(users.admin).post(`/invoices/${invoice.id}/issue`);
  expect(res.status).toBe(200);
  return res.body.data as { id: number; number: string; total: number };
}

beforeEach(async () => {
  users = await resetDatabase();
  main = await createWarehouse(users.admin, "MAIN");
  backup = await createWarehouse(users.admin, "BACK");
  company = await created(await api(users.admin).post("/crm/companies", { name: "Northwind", email: "office@northwind.test" }));
  contact = await created(
    await api(users.admin).post("/crm/contacts", { firstName: "Maria", lastName: "Lopez", email: "maria@northwind.test", companyId: company.id })
  );
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("(a) gap-free invoice numbering", () => {
  it("numbers invoices only when issued, by issue-date year", async () => {
    const draft = await draftInvoice({ issueDate: "2025-06-01", dueDate: "2099-01-01" });
    expect((await api(users.admin).get(`/invoices/${draft.id}`)).body.data.number).toBeNull();

    const res = await api(users.admin).post(`/invoices/${draft.id}/issue`);
    const next = await issuedInvoice({ issueDate: "2026-02-01" });
    const again = await issuedInvoice({ issueDate: "2025-12-31" });

    expect(res.body.data).toMatchObject({ number: "INV-2025-0001", status: "sent" });
    expect(res.body.data.sentAt).not.toBeNull();
    expect(next.number).toBe("INV-2026-0001");
    expect(again.number).toBe("INV-2025-0002");
  });

  it("doesn't burn a number on a failed issue or a rolled-back transaction", async () => {
    const empty = await draftInvoice({ issueDate: "2030-01-05", lines: [] });
    const failed = await api(users.admin).post(`/invoices/${empty.id}/issue`);
    expect(failed.status).toBe(422);

    await expect(
      prisma.$transaction(async (tx) => {
        expect(await nextNumber(tx, "INV", 2030)).toBe("INV-2030-0001");
        throw new Error("roll back");
      })
    ).rejects.toThrow("roll back");

    const invoice = await issuedInvoice({ issueDate: "2030-01-06" });
    expect(invoice.number).toBe("INV-2030-0001");
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: empty.id } })).status).toBe("draft");
  });

  it("gives concurrent issues distinct consecutive numbers", async () => {
    const drafts = [];
    for (let i = 0; i < 6; i++) drafts.push(await draftInvoice({ issueDate: "2026-03-01" }));

    const results = await Promise.all(drafts.map((d) => api(users.admin).post(`/invoices/${d.id}/issue`)));

    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
    const numbers = results.map((r) => r.body.data.number).sort();
    expect(numbers).toEqual(["INV-2026-0001", "INV-2026-0002", "INV-2026-0003", "INV-2026-0004", "INV-2026-0005", "INV-2026-0006"]);
  });

  it("numbers orders when they are created", async () => {
    const product = await stockedProduct(0);
    const first = await createOrder([{ productId: product.id, quantity: 1 }]);
    const second = await createOrder([]);
    const year = new Date().getFullYear();
    expect([first.orderNumber, second.orderNumber]).toEqual([`ORD-${year}-0001`, `ORD-${year}-0002`]);
  });
});

describe("(b) confirming and fulfilling orders", () => {
  it("checks stock net of other confirmed orders", async () => {
    const product = await stockedProduct(3);
    const a = await createOrder([{ productId: product.id, quantity: 2 }]);
    expect((await api(users.admin).post(`/orders/${a.id}/confirm`)).status).toBe(200);

    const b = await createOrder([{ productId: product.id, quantity: 1 }, { productId: product.id, quantity: 1 }]);
    const detail = await api(users.staff).get(`/orders/${b.id}`);
    expect(detail.body.data.lines[0]).toMatchObject({ inStock: 3, available: 1 });

    const refused = await api(users.admin).post(`/orders/${b.id}/confirm`);
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ message: "Not enough stock", errors: { "lines.0": ["Only 1 available"], "lines.1": ["Only 1 available"] } });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("draft");

    // Cancelling A frees its reservation.
    await api(users.admin).post(`/orders/${a.id}/cancel`, { reason: "Changed plans" });
    expect((await api(users.admin).post(`/orders/${b.id}/confirm`)).status).toBe(200);
  });

  it("refuses to confirm an empty order", async () => {
    const order = await createOrder([]);
    expect((await api(users.admin).post(`/orders/${order.id}/confirm`)).status).toBe(422);
  });

  it("fulfils from the preferred warehouse first, marking items sold with movements carrying orderId", async () => {
    const product = await stockedProduct(2, 50);
    await receive(product.id, backup.id, 1);
    const order = await createOrder([{ productId: product.id, quantity: 2, unitPrice: 75.5 }]);
    await api(users.admin).post(`/orders/${order.id}/confirm`);

    const res = await api(users.staff).post(`/orders/${order.id}/fulfil`, { warehouseId: backup.id });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("fulfilled");
    const itemIds: number[] = res.body.data.lines[0].itemIds;
    expect(itemIds).toHaveLength(2);
    const items = await prisma.item.findMany({ where: { id: { in: itemIds } } });
    expect(items.every((item) => item.status === "sold" && item.price.toString() === "75.5")).toBe(true);
    expect(items.map((item) => item.warehouseId).sort()).toEqual([main.id, backup.id].sort());

    const movements = await prisma.stockMovement.findMany({ where: { orderId: order.id } });
    expect(movements).toHaveLength(2);
    expect(movements.every((m) => m.type === "out" && m.reason === "sale" && m.quantity === 1 && m.userId === users.ids.staff)).toBe(true);
    expect(movements.map((m) => m.itemId).sort()).toEqual([...itemIds].sort());
    expect(await prisma.item.count({ where: { productId: product.id, status: "in_stock" } })).toBe(1);
  });

  it("changes nothing when stock ran out since confirming", async () => {
    const product = await stockedProduct(2);
    const order = await createOrder([{ productId: product.id, quantity: 2 }]);
    await api(users.admin).post(`/orders/${order.id}/confirm`);
    const item = await prisma.item.findFirstOrThrow({ where: { productId: product.id } });
    expect((await api(users.admin).post(`/items/${item.id}/sell`)).status).toBe(200);

    const res = await api(users.admin).post(`/orders/${order.id}/fulfil`);

    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual({ "lines.0": ["Only 1 in stock"] });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("confirmed");
    expect(await prisma.stockMovement.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.item.count({ where: { productId: product.id, status: "in_stock" } })).toBe(1);
  });

  it("lets only one of two concurrent fulfils win", async () => {
    const product = await stockedProduct(4);
    const order = await createOrder([{ productId: product.id, quantity: 2 }]);
    await api(users.admin).post(`/orders/${order.id}/confirm`);

    const results = await Promise.all([
      api(users.admin).post(`/orders/${order.id}/fulfil`),
      api(users.staff).post(`/orders/${order.id}/fulfil`),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
    expect(await prisma.stockMovement.count({ where: { orderId: order.id } })).toBe(2);
    expect(await prisma.item.count({ where: { productId: product.id, status: "sold" } })).toBe(2);
  });

  it("refuses to cancel a fulfilled order", async () => {
    const product = await stockedProduct(1);
    const order = await createOrder([{ productId: product.id, quantity: 1 }]);
    await api(users.admin).post(`/orders/${order.id}/confirm`);
    await api(users.admin).post(`/orders/${order.id}/fulfil`);

    const res = await api(users.admin).post(`/orders/${order.id}/cancel`);
    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Fulfilled orders can't be cancelled");
  });
});

describe("(c) payments and invoice statuses", () => {
  it("goes sent -> paid through a partial then a full payment, refusing overpayment", async () => {
    await api(users.admin).patch("/settings/business", { taxRate: 8.25 });
    const invoice = await issuedInvoice();
    expect(invoice.total).toBe(108.25);

    const part = await api(users.admin).post(`/invoices/${invoice.id}/payments`, { amount: 50, method: "card" });
    expect(part.status).toBe(201);
    expect(part.body.data).toMatchObject({ status: "sent", amountPaid: 50, amountDue: 58.25 });

    const over = await api(users.admin).post(`/invoices/${invoice.id}/payments`, { amount: 58.26, method: "cash" });
    expect(over.status).toBe(422);

    const rest = await api(users.admin).post(`/invoices/${invoice.id}/payments`, { amount: 58.25, method: "cash", reference: "R-2" });
    expect(rest.status).toBe(201);
    expect(rest.body.data).toMatchObject({ status: "paid", amountPaid: 108.25, amountDue: 0 });
    expect(rest.body.data.paidAt).not.toBeNull();
    expect(rest.body.data.payments).toHaveLength(2);
    expect(rest.body.data.history.map((h: { toStatus: string }) => h.toStatus)).toEqual(["draft", "sent", "paid"]);

    expect((await api(users.admin).post(`/invoices/${invoice.id}/payments`, { amount: 1, method: "cash" })).status).toBe(422);
    expect((await api(users.admin).post(`/invoices/${invoice.id}/cancel`)).status).toBe(422);
    expect((await api(users.admin).patch(`/invoices/${invoice.id}`, { notes: "x" })).status).toBe(422);
  });

  it("marks paid for the remaining balance, and refuses payments on drafts", async () => {
    const draft = await draftInvoice();
    expect((await api(users.admin).post(`/invoices/${draft.id}/payments`, { amount: 1, method: "cash" })).status).toBe(422);

    const invoice = await issuedInvoice();
    await api(users.admin).post(`/invoices/${invoice.id}/payments`, { amount: 30, method: "cash" });
    const res = await api(users.admin).post(`/invoices/${invoice.id}/mark-paid`, {});
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: "paid", amountDue: 0 });
    expect(res.body.data.payments[1]).toMatchObject({ amount: 70, method: "bank_transfer" });
  });

  it("only edits drafts and only cancels sent invoices while nothing is paid", async () => {
    const draft = await draftInvoice();
    expect((await api(users.admin).patch(`/invoices/${draft.id}`, { lines: [{ description: "Two", quantity: 2, unitPrice: 10 }] })).body.data.total).toBe(20);

    const unpaid = await issuedInvoice();
    const edit = await api(users.admin).patch(`/invoices/${unpaid.id}`, { notes: "late edit" });
    expect(edit.status).toBe(422);
    expect(edit.body.message).toBe("Only draft invoices can be edited");

    const partPaid = await issuedInvoice();
    await api(users.admin).post(`/invoices/${partPaid.id}/payments`, { amount: 10, method: "cash" });
    expect((await api(users.admin).post(`/invoices/${partPaid.id}/cancel`)).status).toBe(422);

    const cancelled = await api(users.admin).post(`/invoices/${unpaid.id}/cancel`, { reason: "Wrong customer" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe("cancelled");
    expect(cancelled.body.data.history.at(-1)).toMatchObject({ fromStatus: "sent", toStatus: "cancelled", note: "Wrong customer" });
    expect((await api(users.admin).post(`/invoices/${draft.id}/cancel`)).status).toBe(200);
  });

  it("computes overdue on read, and the job stores it with a history row", async () => {
    const late = await issuedInvoice({ issueDate: "2026-01-01", dueDate: "2026-01-31" });
    const current = await issuedInvoice({ issueDate: "2026-01-01", dueDate: "2099-01-31" });

    const detail = await api(users.staff).get(`/invoices/${late.id}`);
    expect(detail.body.data.status).toBe("overdue");
    expect(detail.body.data.daysOverdue).toBeGreaterThan(0);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: late.id } })).status).toBe("sent");

    const overdueList = await api(users.admin).get("/invoices?status=overdue");
    const sentList = await api(users.admin).get("/invoices?status=sent");
    expect(overdueList.body.data.map((i: { id: number }) => i.id)).toEqual([late.id]);
    expect(sentList.body.data.map((i: { id: number }) => i.id)).toEqual([current.id]);

    expect(await markOverdueInvoices()).toBe(1);
    expect(await markOverdueInvoices()).toBe(0);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: late.id } })).status).toBe("overdue");
    const history = await prisma.invoiceStatusHistory.findMany({ where: { invoiceId: late.id, toStatus: "overdue" } });
    expect(history).toEqual([expect.objectContaining({ fromStatus: "sent", note: "Past due date", userId: null })]);

    // Overdue invoices still take payments and can be paid off.
    const paid = await api(users.admin).post(`/invoices/${late.id}/mark-paid`, { method: "check" });
    expect(paid.body.data.status).toBe("paid");
  });
});

describe("(d) invoicing an order", () => {
  it("copies lines and the tax rate, and refuses a second live invoice", async () => {
    await api(users.admin).patch("/settings/business", { taxRate: 10, paymentTermsDays: 14 });
    const product = await stockedProduct(3, 49.99);
    const draftOrder = await createOrder([{ productId: product.id, quantity: 3 }]);
    expect((await api(users.admin).post(`/orders/${draftOrder.id}/invoice`)).status).toBe(422);

    await api(users.admin).post(`/orders/${draftOrder.id}/confirm`);
    const res = await api(users.admin).post(`/orders/${draftOrder.id}/invoice`);

    expect(res.status).toBe(201);
    const invoice = res.body.data;
    expect(invoice).toMatchObject({
      status: "draft",
      number: null,
      company: { id: company.id },
      contact: { id: contact.id, email: "maria@northwind.test" },
      order: { id: draftOrder.id, orderNumber: draftOrder.orderNumber },
      subtotal: 149.97,
      taxRate: 10,
      tax: 15,
      total: 164.97,
    });
    expect(invoice.lines).toEqual([
      expect.objectContaining({ product: expect.objectContaining({ id: product.id }), description: `Product ${product.sku} (${product.sku})`, quantity: 3, unitPrice: 49.99, lineTotal: 149.97 }),
    ]);
    expect(invoice.dueDate.slice(0, 10) > invoice.issueDate.slice(0, 10)).toBe(true);

    expect((await api(users.admin).post(`/orders/${draftOrder.id}/invoice`)).status).toBe(409);
    const order = await api(users.staff).get(`/orders/${draftOrder.id}`);
    expect(order.body.data.invoice).toEqual({ id: invoice.id, number: null, status: "draft" });

    // Once cancelled, the order can be invoiced again.
    await api(users.admin).post(`/invoices/${invoice.id}/cancel`);
    expect((await api(users.admin).post(`/orders/${draftOrder.id}/invoice`)).status).toBe(201);
  });
});

describe("(e) permissions", () => {
  it("lets staff read and fulfil, but refuses every financial write", async () => {
    const product = await stockedProduct(2);
    const order = await createOrder([{ productId: product.id, quantity: 1 }]);
    await api(users.admin).post(`/orders/${order.id}/confirm`);
    const invoice = await issuedInvoice();
    const draft = await draftInvoice();
    const staff = api(users.staff);

    const reads = await Promise.all([
      staff.get("/orders"),
      staff.get(`/orders/${order.id}`),
      staff.get("/invoices"),
      staff.get(`/invoices/${invoice.id}`),
      staff.get(`/invoices/${invoice.id}/pdf`),
      staff.get("/invoices/export"),
      staff.get("/settings/business"),
      staff.get("/dashboard/stats"),
    ]);
    // The invoice CSV export needs exports.financial, which staff don't have.
    expect(reads.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 403, 200, 200]);
    expect(reads[7].body.data.erp).toMatchObject({ totalOrders: 1, revenueTotal: null, outstandingInvoices: { count: 1, amount: null } });

    const writes = await Promise.all([
      staff.post("/orders", { companyId: company.id }),
      staff.patch(`/orders/${order.id}`, { notes: "x" }),
      staff.post(`/orders/${order.id}/cancel`),
      staff.post(`/orders/${order.id}/invoice`),
      staff.post("/invoices", { companyId: company.id }),
      staff.patch(`/invoices/${draft.id}`, { notes: "x" }),
      staff.post(`/invoices/${draft.id}/issue`),
      staff.post(`/invoices/${invoice.id}/send`),
      staff.post(`/invoices/${invoice.id}/payments`, { amount: 1, method: "cash" }),
      staff.post(`/invoices/${invoice.id}/mark-paid`),
      staff.post(`/invoices/${invoice.id}/cancel`),
      staff.delete(`/invoices/${draft.id}`),
      staff.patch("/settings/business", { taxRate: 1 }),
      staff.get("/accounts/overview"),
      staff.get(`/accounts/companies/${company.id}`),
    ]);
    expect(writes.map((r) => r.status)).toEqual(Array(15).fill(403));
    expect(await prisma.payment.count()).toBe(0);

    expect((await staff.post(`/orders/${order.id}/fulfil`)).status).toBe(200);
  });

  it("keeps invoice deletion for super admins, and only for drafts", async () => {
    const draft = await draftInvoice();
    const issued = await issuedInvoice();

    expect((await api(users.admin).delete(`/invoices/${draft.id}`)).status).toBe(403);

    const refused = await api(users.superAdmin).delete(`/invoices/${issued.id}`);
    expect(refused.status).toBe(422);
    expect(refused.body.message).toBe("Issued invoices can't be deleted; cancel them instead");

    const deleted = await api(users.superAdmin).delete(`/invoices/${draft.id}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.data).toBeNull();
    expect(await prisma.invoice.findUnique({ where: { id: draft.id } })).toBeNull();
  });

  it("gives clients no access at all", async () => {
    const invoice = await issuedInvoice();
    const client = api(users.client);
    const calls = await Promise.all([
      client.get("/orders"),
      client.get("/orders/1"),
      client.post("/orders", { companyId: company.id }),
      client.post("/orders/1/confirm"),
      client.post("/orders/1/fulfil"),
      client.get("/invoices"),
      client.get("/invoices/export"),
      client.get(`/invoices/${invoice.id}`),
      client.get(`/invoices/${invoice.id}/pdf`),
      client.post("/invoices", { companyId: company.id }),
      client.post(`/invoices/${invoice.id}/payments`, { amount: 1, method: "cash" }),
      client.delete(`/invoices/${invoice.id}`),
      client.get("/accounts/overview"),
      client.get("/settings/business"),
    ]);
    expect(calls.map((r) => r.status)).toEqual(Array(14).fill(403));
  });
});

describe("invoice PDF and accounts", () => {
  it("serves a PDF", async () => {
    const invoice = await issuedInvoice();

    const res = await api(users.staff)
      .get(`/invoices/${invoice.id}/pdf`)
      .buffer(true)
      .parse((response, done) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => done(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="${invoice.number}.pdf"`);
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe("%PDF");
  });

  it("totals the overview from real invoices and payments", async () => {
    const paid = await issuedInvoice();
    await api(users.admin).post(`/invoices/${paid.id}/mark-paid`);
    const late = await issuedInvoice({ issueDate: "2026-01-01", dueDate: "2026-01-31" });
    await api(users.admin).post(`/invoices/${late.id}/payments`, { amount: 25, method: "cash" });
    await draftInvoice();

    const res = await api(users.admin).get("/accounts/overview");

    expect(res.status).toBe(200);
    expect(res.body.data.totals).toEqual({ invoiced: 200, paid: 125, outstanding: 75, overdue: 75, draftCount: 1, openCount: 1, overdueCount: 1 });
    expect(res.body.data.overdueInvoices.map((i: { id: number }) => i.id)).toEqual([late.id]);
    expect(res.body.data.balances).toEqual([
      { company: { id: company.id, name: "Northwind" }, invoiced: 200, paid: 125, outstanding: 75, overdue: 75, invoiceCount: 2 },
    ]);
    expect(res.body.data.paymentsByMonth.at(-1)).toMatchObject({ amount: 125, count: 2 });

    const account = await api(users.admin).get(`/accounts/companies/${company.id}`);
    expect(account.body.data).toMatchObject({ invoiced: 200, paid: 125, outstanding: 75, overdue: 75, invoiceCount: 2, orderCount: 0 });
  });
});
