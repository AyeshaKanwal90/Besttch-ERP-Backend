import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

const saveMock = jest.fn();
const removeMock = jest.fn();
jest.mock("../src/services/storage.service", () => {
  const actual = jest.requireActual("../src/services/storage.service");
  return {
    ...actual,
    storage: { save: (...args: unknown[]) => saveMock(...args), remove: (...args: unknown[]) => removeMock(...args), read: jest.fn() },
  };
});

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const GIF = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(32)]);
const OLD_URL = "http://localhost:4000/uploads/branding/old.png";
const NEW_URL = "http://localhost:4000/uploads/branding/new.png";

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
  db.setting.upsert.mockResolvedValue({});
  saveMock.mockReset().mockResolvedValue(NEW_URL);
  removeMock.mockReset().mockResolvedValue(undefined);
});

const upload = (data: Buffer, filename: string, contentType: string, user = FAKE_ADMIN) =>
  request(app).post("/api/settings/business/logo").set(as(user)).attach("logo", data, { filename, contentType });

describe("POST /api/settings/business/logo", () => {
  it("stores a PNG and returns the settings with its URL", async () => {
    const res = await upload(PNG, "logo.png", "image/png");

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ logoUrl: NEW_URL, companyName: "BestTech Solutions LLC" });
    expect(saveMock).toHaveBeenCalledWith(PNG, { folder: "branding", extension: "png", contentType: "image/png" });
    expect(db.setting.upsert.mock.calls[0][0].update.value).toMatchObject({ logoUrl: NEW_URL });
    expect(removeMock).not.toHaveBeenCalled();
    expect(db.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: "settings.logo_changed",
      actorId: FAKE_ADMIN.id,
      meta: { before: { logoUrl: null }, after: { logoUrl: NEW_URL } },
    });
  });

  it("replaces the previous logo and deletes its file", async () => {
    db.setting.findUnique.mockResolvedValue({ key: "business", value: { logoUrl: OLD_URL, companyName: "Acme" } });

    const res = await upload(PNG, "logo.png", "image/png");

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ logoUrl: NEW_URL, companyName: "Acme" });
    expect(removeMock).toHaveBeenCalledWith(OLD_URL);
  });

  it("answers 422 to a file that isn't really a PNG, JPEG or WebP", async () => {
    const fake = await upload(Buffer.from("not an image at all"), "logo.png", "image/png");
    const gif = await upload(GIF, "logo.png", "image/png");

    expect([fake.status, gif.status]).toEqual([422, 422]);
    expect(fake.body.errors.logo[0]).toMatch(/valid PNG, JPEG or WebP/);
    expect(saveMock).not.toHaveBeenCalled();
    expect(db.setting.upsert).not.toHaveBeenCalled();
  });

  it("answers 422 to a declared type that isn't allowed (SVG, GIF)", async () => {
    const svg = await upload(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "logo.svg", "image/svg+xml");
    expect(svg.status).toBe(422);
    expect(svg.body.errors.logo).toEqual(["Upload a PNG, JPEG or WebP image"]);
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("answers 422 to a file over 1 MB", async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]);
    const res = await upload(big, "logo.png", "image/png");

    expect(res.status).toBe(422);
    expect(res.body.errors.logo).toEqual(["Logo must be 1 MB or smaller"]);
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("answers 422 without a file and 403 to staff", async () => {
    const none = await request(app).post("/api/settings/business/logo").set(as(FAKE_ADMIN));
    const staff = await upload(PNG, "logo.png", "image/png", FAKE_STAFF);
    expect([none.status, staff.status]).toEqual([422, 403]);
  });

  it("removes the new file again when saving the settings fails", async () => {
    db.setting.upsert.mockRejectedValue(new Error("db down"));
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);

    const res = await upload(PNG, "logo.png", "image/png");
    error.mockRestore();

    expect(res.status).toBe(500);
    expect(removeMock).toHaveBeenCalledWith(NEW_URL);
  });
});

describe("DELETE /api/settings/business/logo", () => {
  it("clears the logo and deletes the file", async () => {
    db.setting.findUnique.mockResolvedValue({ key: "business", value: { logoUrl: OLD_URL } });

    const res = await request(app).delete("/api/settings/business/logo").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data.logoUrl).toBeNull();
    expect(db.setting.upsert.mock.calls[0][0].update.value).toMatchObject({ logoUrl: null });
    expect(removeMock).toHaveBeenCalledWith(OLD_URL);
  });
});
