import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, FAKE_SUPER_ADMIN, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("GET /api/settings/business", () => {
  it("returns the defaults when nothing is stored", async () => {
    const res = await request(app).get("/api/settings/business").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      currency: "USD",
      taxRate: 0,
      paymentTermsDays: 30,
      companyName: "BestTech Solutions LLC",
      companyAddress: "",
      companyEmail: "",
      companyPhone: "",
    });
  });

  it("merges stored values over the defaults and lets staff read them", async () => {
    db.setting.findUnique.mockResolvedValue({ key: "business", value: { taxRate: 8.25, companyPhone: "+1 555" } });

    const res = await request(app).get("/api/settings/business").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ taxRate: 8.25, paymentTermsDays: 30, companyPhone: "+1 555" });
  });

  it("answers 403 to clients", async () => {
    const res = await request(app).get("/api/settings/business").set(as(FAKE_CLIENT));
    expect(res.status).toBe(403);
  });
});

describe("PATCH /api/settings/business", () => {
  it("updates only the fields sent", async () => {
    db.setting.findUnique.mockResolvedValue({ key: "business", value: { companyName: "Acme IT" } });
    db.setting.upsert.mockResolvedValue({});

    const res = await request(app)
      .patch("/api/settings/business")
      .set(as(FAKE_ADMIN))
      .send({ taxRate: 8.25, paymentTermsDays: 14, currency: "USD" });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ currency: "USD", taxRate: 8.25, paymentTermsDays: 14, companyName: "Acme IT" });
    const call = db.setting.upsert.mock.calls[0][0];
    expect(call.update.value).toMatchObject({ taxRate: 8.25, paymentTermsDays: 14, companyName: "Acme IT" });
    expect(call.update.value).not.toHaveProperty("currency");
    expect(call.update.updatedById).toBe(FAKE_ADMIN.id);
  });

  it("validates the ranges and refuses another currency", async () => {
    const res = await request(app)
      .patch("/api/settings/business")
      .set(as(FAKE_SUPER_ADMIN))
      .send({ taxRate: 101, paymentTermsDays: 400, currency: "EUR", companyEmail: "nope" });

    expect(res.status).toBe(422);
    expect(Object.keys(res.body.errors).sort()).toEqual(["companyEmail", "currency", "paymentTermsDays", "taxRate"]);
    expect(db.setting.upsert).not.toHaveBeenCalled();
  });

  it("is refused for staff and clients", async () => {
    const staff = await request(app).patch("/api/settings/business").set(as(FAKE_STAFF)).send({ taxRate: 1 });
    const client = await request(app).patch("/api/settings/business").set(as(FAKE_CLIENT)).send({ taxRate: 1 });
    expect([staff.status, client.status]).toEqual([403, 403]);
  });
});
