import request from "supertest";
import ExcelJS from "exceljs";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

const ROW = {
  id: 7,
  at: new Date("2026-12-01T10:00:00.000Z"),
  actor: { id: 1, name: "Super Admin", email: "admin@besttech.com" },
  actorEmail: "admin@besttech.com",
  action: "invoice.issued",
  entityType: "invoice",
  entityId: "12",
  summary: "Issued invoice INV-2026-0001",
  meta: { number: "INV-2026-0001", from: "draft", to: "sent" },
  ip: "127.0.0.1",
};

const SYSTEM_ROW = { ...ROW, id: 8, actor: null, actorEmail: "system", action: "invoice.marked_overdue", meta: null, ip: null };

const binary = (res: request.Response, callback: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on("data", (chunk: Buffer) => chunks.push(chunk));
  res.on("end", () => callback(null, Buffer.concat(chunks)));
};

const download = (path: string, user = FAKE_SUPER_ADMIN) => request(app).get(path).set(as(user)).buffer(true).parse(binary);

const stamp = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.setting.findMany.mockResolvedValue([]);
  db.auditLog.count.mockResolvedValue(2);
  db.auditLog.findMany.mockResolvedValue([ROW, SYSTEM_ROW]);
});

describe("GET /api/exports/audit-logs", () => {
  it("answers 403 to admins and staff", async () => {
    const admin = await download("/api/exports/audit-logs?format=xlsx", FAKE_ADMIN);
    const staff = await download("/api/exports/audit-logs?format=pdf", FAKE_STAFF);

    expect([admin.status, staff.status]).toEqual([403, 403]);
    expect(db.auditLog.findMany).not.toHaveBeenCalled();
  });

  it("gives super admins the xlsx with the meta as JSON", async () => {
    const res = await download("/api/exports/audit-logs?format=xlsx");

    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="audit-logs-${stamp()}.xlsx"`);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body as unknown as ExcelJS.Buffer);
    const sheet = workbook.getWorksheet("Audit log")!;
    expect(sheet.getRow(1).values).toEqual([undefined, "Time", "User", "Action", "Entity", "Summary", "IP", "Meta"]);
    const first = sheet.getRow(2);
    expect(first.getCell(2).value).toBe("Super Admin (admin@besttech.com)");
    expect(first.getCell(3).value).toBe("invoice.issued");
    expect(first.getCell(4).value).toBe("invoice #12");
    expect(first.getCell(6).value).toBe("127.0.0.1");
    expect(JSON.parse(String(first.getCell(7).value))).toEqual(ROW.meta);
    expect(sheet.getRow(3).getCell(2).value).toBe("system");
    expect(sheet.getRow(3).getCell(7).value).toBeNull();
  });

  it("gives super admins the PDF without the meta column", async () => {
    const res = await download("/api/exports/audit-logs?format=pdf");

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="audit-logs-${stamp()}.pdf"`);
    expect(res.body.subarray(0, 4).toString()).toBe("%PDF");
  });

  it("applies the same filters as the list", async () => {
    const res = await download(
      "/api/exports/audit-logs?format=xlsx&actorId=3&action=invoice.&entityType=invoice&entityId=12&from=2026-12-01&to=2026-12-02&search=INV"
    );

    expect(res.status).toBe(200);
    const args = db.auditLog.findMany.mock.calls[0][0];
    expect(args.where.AND).toEqual([
      { actorId: 3 },
      { action: { startsWith: "invoice." } },
      { entityType: "invoice" },
      { entityId: "12" },
      { at: { gte: new Date("2026-12-01"), lt: new Date("2026-12-03") } },
      {
        OR: [
          { summary: { contains: "INV", mode: "insensitive" } },
          { actorEmail: { contains: "INV", mode: "insensitive" } },
        ],
      },
    ]);
    expect(db.auditLog.count.mock.calls[0][0].where).toEqual(args.where);
    expect(args.orderBy).toEqual([{ at: "desc" }, { id: "desc" }]);
  });

  it("answers 422 for bad filters and too many rows", async () => {
    expect((await download("/api/exports/audit-logs?format=xlsx&from=nope")).status).toBe(422);
    db.auditLog.count.mockResolvedValue(10001);
    expect((await download("/api/exports/audit-logs?format=pdf")).status).toBe(422);
  });
});
