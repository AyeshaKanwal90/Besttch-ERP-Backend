import bcrypt from "bcryptjs";
import request from "supertest";

jest.mock("../src/config/prisma", () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    rolePermission: {
      findMany: jest.fn(),
    },
    loginEvent: {
      create: jest.fn(),
    },
  },
}));

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { PERMISSION_NAMES } from "../src/constants/permissions";
import { FAKE_CLIENT, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { resetRateLimits } from "../src/middleware/rateLimit";

const app = createApp();
const findFirst = prisma.user.findFirst as jest.Mock;
const update = prisma.user.update as jest.Mock;
const loginEvent = prisma.loginEvent.create as jest.Mock;

const SEEDED_USER = {
  id: 1,
  name: "System Administrator",
  email: "admin@besttech.com",
  phone: null,
  avatarUrl: null,
  status: "active",
  lastLoginAt: null,
  createdAt: new Date(),
  roleId: 1,
  role: { id: 1, name: "super_admin", displayName: "Super Admin" },
};

describe("POST /api/auth/login", () => {
  beforeEach(() => {
    findFirst.mockReset();
    update.mockReset();
    loginEvent.mockReset();
  });

  it("logs in with valid credentials and sets a cookie", async () => {
    const passwordHash = await bcrypt.hash("Admin@123", 10);
    findFirst.mockResolvedValue({ ...SEEDED_USER, password: passwordHash });
    update.mockResolvedValue(SEEDED_USER);

    const res = await request(app).post("/api/auth/login").send({
      email: "admin@besttech.com",
      password: "Admin@123",
    });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.email).toBe("admin@besttech.com");
    expect(res.headers["set-cookie"]?.[0]).toMatch(/besttech_token=/);
    expect(res.headers["set-cookie"]?.[0]).toMatch(/HttpOnly/);
    expect(res.headers["set-cookie"]?.[0]).toMatch(/SameSite=Lax/);
    expect(res.body.data.permissions).toEqual([...PERMISSION_NAMES]);
    expect(res.body.data.password).toBeUndefined();
  });

  it("rejects an invalid password with a clear message", async () => {
    const passwordHash = await bcrypt.hash("Admin@123", 10);
    findFirst.mockResolvedValue({ ...SEEDED_USER, password: passwordHash });

    const res = await request(app).post("/api/auth/login").send({
      email: "admin@besttech.com",
      password: "wrong-password",
    });

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/invalid email or password/i);
  });

  it("returns 400 for a body that isn't valid JSON", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .set("Content-Type", "application/json")
      .send('{"email": ');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it("rejects an unknown email", async () => {
    findFirst.mockResolvedValue(null);

    const res = await request(app).post("/api/auth/login").send({
      email: "nobody@besttech.com",
      password: "whatever123",
    });

    expect(res.status).toBe(401);
  });
});

describe("login events", () => {
  beforeEach(async () => {
    await resetRateLimits();
    findFirst.mockReset();
    update.mockReset();
    loginEvent.mockReset();
  });

  it("records a successful login with the ip and user agent, never the password", async () => {
    findFirst.mockResolvedValue({ ...SEEDED_USER, password: await bcrypt.hash("Admin@123", 4) });
    update.mockResolvedValue(SEEDED_USER);

    const res = await request(app)
      .post("/api/auth/login")
      .set("User-Agent", "jest-agent")
      .send({ email: "admin@besttech.com", password: "Admin@123" });

    expect(res.status).toBe(200);
    expect(loginEvent).toHaveBeenCalledTimes(1);
    const data = loginEvent.mock.calls[0][0].data;
    expect(data).toMatchObject({ email: "admin@besttech.com", userId: 1, success: true, userAgent: "jest-agent" });
    expect(typeof data.ip).toBe("string");
    expect(JSON.stringify(data)).not.toContain("Admin@123");
  });

  it("records a wrong password against the account", async () => {
    findFirst.mockResolvedValue({ ...SEEDED_USER, password: await bcrypt.hash("Admin@123", 4) });

    await request(app).post("/api/auth/login").send({ email: "admin@besttech.com", password: "nope-nope" });

    expect(loginEvent.mock.calls[0][0].data).toMatchObject({ email: "admin@besttech.com", userId: 1, success: false });
    expect(JSON.stringify(loginEvent.mock.calls[0][0].data)).not.toContain("nope-nope");
  });

  it("records an unknown email without a user", async () => {
    findFirst.mockResolvedValue(null);

    await request(app).post("/api/auth/login").send({ email: "ghost@besttech.com", password: "whatever123" });

    expect(loginEvent.mock.calls[0][0].data).toMatchObject({ email: "ghost@besttech.com", userId: null, success: false });
  });

  it("still logs in when the event can't be written", async () => {
    findFirst.mockResolvedValue({ ...SEEDED_USER, password: await bcrypt.hash("Admin@123", 4) });
    update.mockResolvedValue(SEEDED_USER);
    loginEvent.mockRejectedValue(new Error("db down"));
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);

    const res = await request(app).post("/api/auth/login").send({ email: "admin@besttech.com", password: "Admin@123" });

    expect(res.status).toBe(200);
    spy.mockRestore();
  });
});

describe("GET /api/auth/me", () => {
  beforeEach(() => {
    findFirst.mockReset();
    useDefaultPermissions(prisma.rolePermission.findMany as jest.Mock);
    useValidSessions(prisma.user.findUnique as jest.Mock);
  });

  it("includes the staff role's permissions", async () => {
    findFirst.mockResolvedValue({ ...SEEDED_USER, id: 3, roleId: 3, role: { id: 3, name: "staff", displayName: "Staff" } });

    const res = await request(app).get("/api/auth/me").set("Cookie", makeAuthCookie(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data.permissions).toContain("items.update");
    expect(res.body.data.permissions).not.toContain("products.create");
  });

  it("lets a client read their own profile", async () => {
    findFirst.mockResolvedValue({ ...SEEDED_USER, id: 4, roleId: 4, role: { id: 4, name: "client", displayName: "Client" } });

    const res = await request(app).get("/api/auth/me").set("Cookie", makeAuthCookie(FAKE_CLIENT));

    expect(res.status).toBe(200);
    expect(res.body.data.permissions).toEqual([
      "shipments.view.own",
      "invoices.view.own",
      "accounts.view.own",
      "support.create.own",
      "invoices.download.own",
      "orders.view.own",
      "profile.update.own",
    ]);
  });

  it("rejects a request without a token", async () => {
    const res = await request(app).get("/api/auth/me");
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });
});

describe("Protected routes", () => {
  it("reject requests without a token with 401", async () => {
    const res = await request(app).get("/api/users");
    expect(res.status).toBe(401);
  });
});
