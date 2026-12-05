import request from "supertest";
import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { invoiceRow, MockPrisma, resetErpMocks } from "./helpers/erp";
import * as settingsLogo from "../src/services/settingsLogo.service";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });
const D = (value: string | number) => new Prisma.Decimal(value);

const ALL = ["revenue", "orders-report", "stock", "crm", "shipments-report", "invoices", "orders", "inventory", "shipments", "leads", "contacts"];
const FINANCIAL = ["revenue", "orders-report", "stock", "invoices", "orders"];

/** Every query answers "nothing", so each export can render. */
function emptyData(mock: MockPrisma) {
  for (const model of Object.keys(mock)) {
    if (model.startsWith("$") || model === "user" || model === "rolePermission") continue;
    mock[model].findMany?.mockResolvedValue([]);
    mock[model].count?.mockResolvedValue(0);
    mock[model].groupBy?.mockResolvedValue([]);
  }
  mock.$queryRaw.mockResolvedValue([]);
}

const binary = (res: request.Response, callback: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => chunks.push(chunk));
  res.on("end", () => callback(null, Buffer.concat(chunks)));
};

const download = (path: string, user = FAKE_ADMIN) => request(app).get(path).set(as(user)).buffer(true).parse(binary);

async function workbookOf(body: Buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(body as unknown as ExcelJS.Buffer);
  return workbook;
}

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  emptyData(db);
});

describe("export access", () => {
  it.each(FINANCIAL)("refuses staff the financial export %s", async (name) => {
    const res = await download(`/api/exports/${name}?format=xlsx`, FAKE_STAFF);
    expect(res.status).toBe(403);
  });

  it("refuses staff the invoice CSV export too", async () => {
    expect((await request(app).get("/api/invoices/export").set(as(FAKE_STAFF))).status).toBe(403);
  });

  it.each(ALL)("refuses clients the %s export", async (name) => {
    expect((await download(`/api/exports/${name}?format=pdf`, FAKE_CLIENT)).status).toBe(403);
  });

  it("answers 404 for an unknown export and 401 without a session", async () => {
    expect((await download("/api/exports/salaries?format=xlsx")).status).toBe(404);
    expect((await request(app).get("/api/exports/revenue?format=xlsx")).status).toBe(401);
  });

  it("answers 422 for a missing or unknown format", async () => {
    const missing = await download("/api/exports/revenue");
    const csv = await download("/api/exports/revenue?format=csv");
    expect([missing.status, csv.status]).toEqual([422, 422]);
    expect(missing.body.toString()).toContain("format");
  });

  it("answers 422 for an invalid range", async () => {
    expect((await download("/api/exports/revenue?format=xlsx&from=2026-12-02&to=2026-12-01")).status).toBe(422);
  });

  it("answers 422 when the export would hold more than 10,000 rows", async () => {
    db.invoice.count.mockResolvedValue(10001);
    const res = await download("/api/exports/invoices?format=xlsx");
    expect(res.status).toBe(422);
    expect(JSON.parse(res.body.toString()).message).toBe("Too many rows - narrow the filters");
  });
});

describe("export files", () => {
  const stamp = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  it.each(ALL.flatMap((name) => [[name, "xlsx"], [name, "pdf"]]))("renders %s as %s for super admins", async (name, format) => {
    const res = await download(`/api/exports/${name}?format=${format}`, FAKE_SUPER_ADMIN);

    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="${name}-${stamp()}.${format}"`);
    if (format === "pdf") {
      expect(res.headers["content-type"]).toBe("application/pdf");
      expect(res.body.subarray(0, 4).toString()).toBe("%PDF");
    } else {
      expect(res.headers["content-type"]).toContain("spreadsheetml");
      expect((await workbookOf(res.body)).getWorksheet("Summary")).toBeDefined();
    }
  });

  it("exports the revenue report with the same numbers as the endpoint", async () => {
    db.invoice.findMany.mockResolvedValue([
      { id: 1, status: "sent", issueDate: new Date("2026-11-02T00:00:00Z"), dueDate: new Date("2099-01-01T00:00:00Z"), total: D(200), tax: D(10), amountPaid: D(0), company: { id: 1, name: "Northwind" } },
    ]);
    db.payment.findMany.mockResolvedValue([]);
    const query = "from=2026-11-01&to=2026-11-03&companyId=1";

    const json = await request(app).get(`/api/reports/revenue?${query}`).set(as(FAKE_ADMIN));
    const res = await download(`/api/exports/revenue?format=xlsx&${query}`);

    const workbook = await workbookOf(res.body);
    expect(workbook.worksheets.map((s) => s.name)).toEqual(["Summary", "Series", "By company", "By method"]);
    const series = workbook.getWorksheet("Series")!;
    expect(series.getRow(1).values).toEqual([undefined, "Period", "Invoiced", "Paid"]);
    expect(series.rowCount).toBe(1 + json.body.data.series.length);
    expect(series.getCell("B3").value).toBe(200);
    expect(workbook.getWorksheet("By company")!.getCell("A2").value).toBe("Northwind");
    // Both calls asked the database the same thing.
    expect(db.invoice.findMany.mock.calls[1][0].where).toEqual(db.invoice.findMany.mock.calls[0][0].where);
  });

  it("loads the company logo from the settings for PDFs only", async () => {
    const logoUrl = "http://localhost:4000/uploads/branding/logo.png";
    db.setting.findUnique.mockResolvedValue({ key: "business", value: { logoUrl } });
    const load = jest.spyOn(settingsLogo, "loadLogoForPdf").mockResolvedValue(null);

    expect((await download("/api/exports/orders?format=xlsx")).status).toBe(200);
    expect(load).not.toHaveBeenCalled();
    const pdf = await download("/api/exports/orders?format=pdf");

    expect(pdf.status).toBe(200);
    expect(load).toHaveBeenCalledWith(logoUrl);
    load.mockRestore();
  });

  it("exports the invoice list through the list query", async () => {
    db.invoice.count.mockResolvedValue(1);
    db.invoice.findMany.mockResolvedValue([invoiceRow({ number: "INV-2026-0001", status: "sent", company: { id: 1, name: "-Evil Corp" } })]);

    const res = await download("/api/exports/invoices?format=xlsx&status=sent&search=INV");

    expect(res.status).toBe(200);
    const sheet = (await workbookOf(res.body)).getWorksheet("Invoices")!;
    expect(sheet.getCell("A2").value).toBe("INV-2026-0001");
    expect(sheet.getCell("B2").value).toBe("'-Evil Corp");
    expect(sheet.getCell("I2").value).toBe(108.25);
    const args = db.invoice.findMany.mock.calls[0][0];
    expect(args.take).toBe(10000);
    expect(args.where.AND[0].OR[0]).toEqual({ number: { contains: "INV", mode: "insensitive" } });
  });
});
