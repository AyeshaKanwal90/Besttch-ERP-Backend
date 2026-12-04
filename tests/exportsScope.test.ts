import request from "supertest";
import ExcelJS from "exceljs";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks, userRef } from "./helpers/erp";
import { shipmentRow } from "./helpers/logistics";
import { leadRow } from "./helpers/crm";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

const binary = (res: request.Response, callback: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => chunks.push(chunk));
  res.on("end", () => callback(null, Buffer.concat(chunks)));
};
const download = (path: string, user = FAKE_STAFF) => request(app).get(path).set(as(user)).buffer(true).parse(binary);

async function sheetOf(body: Buffer, name: string) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(body as unknown as ExcelJS.Buffer);
  return workbook.getWorksheet(name)!;
}

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  for (const model of ["lead", "contact", "shipment", "shipmentEvent", "deal", "product", "item", "warehouse"]) {
    db[model].findMany.mockResolvedValue([]);
    db[model].count.mockResolvedValue(0);
    db[model].groupBy.mockResolvedValue([]);
  }
  db.$queryRaw.mockResolvedValue([]);
});

/** The scope clause the list service put first in its where. */
const scopeOf = (mock: jest.Mock) => mock.mock.calls[0][0].where.AND[0];

describe("scoped exports for staff", () => {
  it("exports only the staff member's leads", async () => {
    db.lead.count.mockResolvedValue(1);
    db.lead.findMany.mockResolvedValue([leadRow({ name: "Mine", assignedTo: userRef(3, "Staff") })]);

    const res = await download("/api/exports/leads?format=xlsx&status=new");

    expect(res.status).toBe(200);
    expect(scopeOf(db.lead.findMany)).toMatchObject({ assignedToId: FAKE_STAFF.id, deletedAt: null });
    expect(scopeOf(db.lead.count)).toMatchObject({ assignedToId: FAKE_STAFF.id });
    const sheet = await sheetOf(res.body, "Leads");
    expect(sheet.rowCount).toBe(2);
    expect(sheet.getCell("A2").value).toBe("Mine");
    const summary = await sheetOf(res.body, "Summary");
    expect(summary.getCell("B3").value).toBe("Status: new; Scope: Assigned to you");
  });

  it("exports only the staff member's shipments", async () => {
    db.shipment.count.mockResolvedValue(1);
    db.shipment.findMany.mockResolvedValue([shipmentRow()]);

    const res = await download("/api/exports/shipments?format=pdf");

    expect(res.status).toBe(200);
    expect(res.body.subarray(0, 4).toString()).toBe("%PDF");
    expect(scopeOf(db.shipment.findMany)).toEqual({ assignedToId: FAKE_STAFF.id });
  });

  it("exports only the staff member's contacts", async () => {
    await download("/api/exports/contacts?format=xlsx");
    expect(scopeOf(db.contact.findMany)).toMatchObject({ ownerId: FAKE_STAFF.id });
  });

  it("scopes the CRM and shipment report exports to the staff member", async () => {
    expect((await download("/api/exports/crm?format=xlsx")).status).toBe(200);
    expect(db.lead.groupBy.mock.calls[0][0].where).toMatchObject({ assignedToId: FAKE_STAFF.id });
    expect(db.deal.groupBy.mock.calls[0][0].where).toMatchObject({ assignedToId: FAKE_STAFF.id });

    expect((await download("/api/exports/shipments-report?format=xlsx")).status).toBe(200);
    expect(db.shipment.findMany.mock.calls[0][0].where.AND[0]).toEqual({ assignedToId: FAKE_STAFF.id });
    expect(db.shipmentEvent.findMany.mock.calls[0][0].where.shipment).toEqual({ assignedToId: FAKE_STAFF.id });
  });

  it("refuses archived leads to staff, like the list", async () => {
    expect((await download("/api/exports/leads?format=xlsx&archived=true")).status).toBe(403);
  });

  it("lets staff export the inventory list", async () => {
    db.product.count.mockResolvedValue(1);
    db.product.findMany.mockResolvedValue([
      { id: 5, sku: "LAP", barcode: "B1", name: "Laptop", unitPrice: 999, reorderLevel: 2, category: null, _count: { items: 3 } },
    ]);
    db.item.groupBy.mockResolvedValue([{ productId: 5, warehouseId: 1, _count: { _all: 3 } }]);
    db.warehouse.findMany.mockResolvedValue([{ id: 1, name: "Main", code: "MAIN" }]);

    const res = await download("/api/exports/inventory?format=xlsx");

    expect(res.status).toBe(200);
    const sheet = await sheetOf(res.body, "Products");
    expect(sheet.getRow(1).values).toEqual(expect.arrayContaining(["Unit price", "Reorder level", "Total stock", "Stock MAIN"]));
    expect(sheet.getCell("I2").value).toBe(3);
  });
});

describe("scoped exports for admins", () => {
  it("exports every lead", async () => {
    await download("/api/exports/leads?format=xlsx", FAKE_ADMIN);
    expect(scopeOf(db.lead.findMany)).toEqual({ deletedAt: null });
  });
});
