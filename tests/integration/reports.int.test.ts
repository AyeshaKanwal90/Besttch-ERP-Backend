import request from "supertest";
import ExcelJS from "exceljs";
import { api, app, createProduct, createWarehouse, prisma, resetDatabase, type TestUsers } from "./helpers";
import { resetRateLimits } from "../../src/middleware/rateLimit";

let users: TestUsers;
let company: { id: number };
let product: { id: number };

async function created<T = { id: number }>(res: request.Response): Promise<T> {
  if (res.status !== 201) throw new Error(`Expected 201, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data as T;
}

const ok = (res: request.Response) => {
  if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data;
};

const order = (quantity: number) =>
  api(users.admin).post("/orders", { companyId: company.id, lines: [{ productId: product.id, quantity, unitPrice: 100 }] }).then((r) => created(r));

async function issuedInvoice(unitPrice: number) {
  const invoice = await created(
    await api(users.admin).post("/invoices", { companyId: company.id, lines: [{ description: "Service", quantity: 1, unitPrice }] })
  );
  ok(await api(users.admin).post(`/invoices/${invoice.id}/issue`));
  return invoice;
}

const binary = (res: request.Response, callback: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => chunks.push(chunk));
  res.on("end", () => callback(null, Buffer.concat(chunks)));
};
const download = (cookie: string, path: string) => request(app).get(`/api${path}`).set("Cookie", cookie).buffer(true).parse(binary);

async function dataRows(body: Buffer, sheetName: string) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(body as unknown as ExcelJS.Buffer);
  const sheet = workbook.getWorksheet(sheetName)!;
  return sheet.getSheetValues().slice(2).filter(Boolean) as unknown[][];
}

beforeEach(async () => {
  users = await resetDatabase();
  const main = await createWarehouse(users.admin, "MAIN");
  product = await createProduct(users.admin, { unitPrice: 100 });
  expect((await api(users.admin).post("/stock-adjustments", { type: "receive", reason: "Setup", lines: [{ productId: product.id, warehouseId: main.id, quantity: 10 }] })).status).toBe(201);
  company = await created(await api(users.admin).post("/crm/companies", { name: "Northwind" }));
});

afterAll(async () => {
  await prisma.$disconnect();
});

const sum = (rows: Record<string, number>[], key: string) => Math.round(rows.reduce((t, r) => t + r[key], 0) * 100) / 100;

describe("(a) report numbers", () => {
  it("totals revenue from issued invoices and payments", async () => {
    await created(await api(users.admin).post("/invoices", { companyId: company.id, lines: [{ description: "Draft", quantity: 1, unitPrice: 999 }] }));
    const a = await issuedInvoice(100);
    await issuedInvoice(250);
    const cancelled = await issuedInvoice(70);
    ok(await api(users.admin).post(`/invoices/${cancelled.id}/cancel`, { reason: "Duplicate" }));
    await created(await api(users.admin).post(`/invoices/${a.id}/payments`, { amount: 60, method: "card" }));

    const data = ok(await api(users.admin).get("/reports/revenue"));

    expect(data.totals).toEqual({ invoiced: 350, paid: 60, outstanding: 290, overdue: 0, taxInvoiced: 0, invoiceCount: 2, paymentCount: 1 });
    expect(data.range.groupBy).toBe("day");
    expect(data.series).toHaveLength(30);
    expect(sum(data.series, "invoiced")).toBe(350);
    expect(sum(data.series, "paid")).toBe(60);
    expect(data.byCompany).toEqual([{ company: { id: company.id, name: "Northwind" }, invoiced: 350, paid: 60, outstanding: 290 }]);
    expect(data.byMethod.find((m: { method: string }) => m.method === "card")).toEqual({ method: "card", amount: 60, count: 1 });
  });

  it("counts every order and values confirmed ones", async () => {
    await order(2);
    const confirmed = await order(3);
    ok(await api(users.admin).post(`/orders/${confirmed.id}/confirm`));
    const cancelled = await order(1);
    ok(await api(users.admin).post(`/orders/${cancelled.id}/cancel`, { reason: "No longer needed" }));

    const data = ok(await api(users.admin).get("/reports/orders?groupBy=week"));

    expect(data.totals).toMatchObject({ count: 3, value: 300, averageValue: 300 });
    expect(data.totals.byStatus).toEqual([
      { status: "draft", count: 1, value: 200 },
      { status: "confirmed", count: 1, value: 300 },
      { status: "fulfilled", count: 0, value: 0 },
      { status: "cancelled", count: 1, value: 100 },
    ]);
    expect(sum(data.series, "count")).toBe(3);
    expect(sum(data.series, "value")).toBe(300);
    expect(data.topProducts).toEqual([{ product: expect.objectContaining({ id: product.id }), quantity: 3, value: 300 }]);
    expect(data.topCompanies).toEqual([{ company: { id: company.id, name: "Northwind" }, orders: 1, value: 300 }]);
  });
});

describe("(b) staff exports", () => {
  it("only hold the staff member's leads and shipments", async () => {
    await created(await api(users.admin).post("/crm/leads", { name: "Mine Lead", assignedToId: users.ids.staff }));
    await created(await api(users.admin).post("/crm/leads", { name: "Other Lead", assignedToId: users.ids.admin }));
    for (const assignedToId of [users.ids.staff, null]) {
      const o = await order(1);
      ok(await api(users.admin).post(`/orders/${o.id}/confirm`));
      await created(await api(users.admin).post("/shipments", { orderId: o.id, assignedToId }));
    }

    const leads = await download(users.staff, "/exports/leads?format=xlsx");
    expect(leads.status).toBe(200);
    expect((await dataRows(leads.body, "Leads")).map((row) => row[1])).toEqual(["Mine Lead"]);

    const shipments = await download(users.staff, "/exports/shipments?format=xlsx");
    expect(shipments.status).toBe(200);
    const rows = await dataRows(shipments.body, "Shipments");
    expect(rows).toHaveLength(1);
    expect(rows[0][7]).toBe("Test staff");

    const all = await download(users.admin, "/exports/leads?format=xlsx");
    expect(await dataRows(all.body, "Leads")).toHaveLength(2);
  });

  it("refuse every financial export", async () => {
    for (const name of ["revenue", "orders-report", "stock", "invoices", "orders"]) {
      for (const format of ["xlsx", "pdf"]) {
        expect((await download(users.staff, `/exports/${name}?format=${format}`)).status).toBe(403);
      }
    }
    expect((await api(users.staff).get("/invoices/export")).status).toBe(403);
    expect((await download(users.admin, "/exports/revenue?format=pdf")).status).toBe(200);
  });
});

describe("(c) login events", () => {
  it("are written on success and failure and shown to super admins only", async () => {
    await resetRateLimits();
    const good = await request(app).post("/api/auth/login").set("User-Agent", "int-test").send({ email: "staff@test.local", password: "Password@123" });
    const bad = await request(app).post("/api/auth/login").send({ email: "staff@test.local", password: "Wrong@123" });
    const unknown = await request(app).post("/api/auth/login").send({ email: "nobody@test.local", password: "Wrong@123" });
    expect([good.status, bad.status, unknown.status]).toEqual([200, 401, 401]);

    const events = await prisma.loginEvent.findMany({ orderBy: { id: "asc" } });
    expect(events.map((e) => [e.email, e.success, e.userId])).toEqual([
      ["staff@test.local", true, users.ids.staff],
      ["staff@test.local", false, users.ids.staff],
      ["nobody@test.local", false, null],
    ]);
    expect(events[0].userAgent).toBe("int-test");
    expect(JSON.stringify(events)).not.toContain("Password@123");

    const data = ok(await api(users.superAdmin).get("/dashboard/system"));
    expect(data.recentLogins).toHaveLength(3);
    expect(data.recentLogins[0]).toMatchObject({ email: "nobody@test.local", success: false, user: null });
    expect(data.recentLogins[2].user).toMatchObject({ id: users.ids.staff, role: "staff" });
    expect(data.failedLoginsLast24h).toBe(2);
    expect(data.usersByRole).toContainEqual({ role: "staff", total: 1, active: 1, inactive: 0 });
    expect(data.counts.users).toBe(4);

    expect((await api(users.admin).get("/dashboard/system")).status).toBe(403);
  });
});
