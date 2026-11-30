import request from "supertest";

jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { createApp } from "../src/app";
import { FAKE_ADMIN, FAKE_CLIENT, FAKE_STAFF, makeAuthCookie, useValidSessions } from "./helpers/authToken";
import { useDefaultPermissions } from "./helpers/permissions";
import { MockPrisma, resetErpMocks, userRef } from "./helpers/erp";

const app = createApp();
const db = prisma as unknown as MockPrisma;
const as = (user: typeof FAKE_ADMIN) => ({ Cookie: makeAuthCookie(user) });

// Local times, so the on-time and weekly maths don't depend on the time zone.
const local = (day: number, hour = 9) => new Date(2026, 10, day, hour);
const dateOnly = (day: number) => new Date(Date.UTC(2026, 10, day));

const row = (overrides: Record<string, unknown>) => ({
  status: "pending",
  carrier: null,
  isDelayed: false,
  expectedDeliveryAt: null,
  shippedAt: null,
  deliveredAt: null,
  createdAt: local(2),
  events: [],
  ...overrides,
});

const ROWS = [
  // A: UPS, delivered on the expected day, 2 days in transit.
  row({ status: "delivered", carrier: "UPS", expectedDeliveryAt: dateOnly(10), createdAt: local(6), shippedAt: local(8), deliveredAt: local(10) }),
  // B: FedEx, delivered two days late after a delay flag, 4 days in transit.
  row({ status: "delivered", carrier: "FedEx", isDelayed: true, expectedDeliveryAt: dateOnly(9), createdAt: local(5), shippedAt: local(7), deliveredAt: local(11), events: [{ at: local(9) }] }),
  // C: UPS, in transit and delayed.
  row({ status: "shipped", carrier: "UPS", isDelayed: true, createdAt: local(12), shippedAt: local(13), events: [{ at: local(13, 12) }] }),
  // D: no carrier yet.
  row({ status: "pending", createdAt: local(14) }),
  // E: UPS, delivered without an expected date, 1 day in transit.
  row({ status: "delivered", carrier: "UPS", createdAt: local(2), shippedAt: local(3), deliveredAt: local(4) }),
];

beforeEach(() => {
  resetErpMocks(db);
  useDefaultPermissions(db.rolePermission.findMany);
  useValidSessions(db.user.findUnique);
});

describe("GET /api/shipments/reports/summary", () => {
  it("computes the totals, on-time rate and averages", async () => {
    db.shipment.findMany.mockResolvedValue(ROWS);

    const res = await request(app).get("/api/shipments/reports/summary?from=2026-11-02&to=2026-11-15").set(as(FAKE_ADMIN));

    expect(res.status).toBe(200);
    expect(res.body.data.scope).toBe("all");
    expect(res.body.data.totals).toEqual({
      created: 5,
      pending: 1,
      packed: 0,
      shipped: 1,
      delivered: 3,
      inTransit: 1,
      delayed: 1,
      everDelayed: 2,
      onTimeRate: 0.5,
      avgTransitDays: 2.3,
      avgFulfilmentDays: 1.5,
    });
    const where = db.shipment.findMany.mock.calls[0][0].where.AND;
    expect(where[0]).toEqual({});
    expect(where[2].createdAt.lt.toISOString()).toBe("2026-11-16T00:00:00.000Z");
  });

  it("breaks the figures down by carrier", async () => {
    db.shipment.findMany.mockResolvedValue(ROWS);

    const res = await request(app).get("/api/shipments/reports/summary").set(as(FAKE_ADMIN));

    expect(res.body.data.byCarrier).toEqual([
      { carrier: "UPS", shipments: 3, delivered: 2, onTime: 1, onTimeRate: 1, avgTransitDays: 1.5, delayed: 1 },
      { carrier: "FedEx", shipments: 1, delivered: 1, onTime: 0, onTimeRate: 0, avgTransitDays: 4, delayed: 1 },
      { carrier: "Unassigned", shipments: 1, delivered: 0, onTime: 0, onTimeRate: 0, avgTransitDays: 0, delayed: 0 },
    ]);
  });

  it("buckets by week starting Monday", async () => {
    db.shipment.findMany.mockResolvedValue(ROWS);

    const res = await request(app).get("/api/shipments/reports/summary?from=2026-11-03&to=2026-11-20").set(as(FAKE_ADMIN));

    const week = (period: string) => res.body.data.byPeriod.find((p: { period: string }) => p.period === period);
    expect(week("2026-11-02")).toEqual({ period: "2026-11-02", created: 3, shipped: 3, delivered: 1, delayed: 0 });
    expect(week("2026-11-09")).toEqual({ period: "2026-11-09", created: 2, shipped: 1, delivered: 2, delayed: 2 });
    expect(week("2026-11-16")).toEqual({ period: "2026-11-16", created: 0, shipped: 0, delivered: 0, delayed: 0 });
  });

  it("filters by carrier, with Unassigned meaning none", async () => {
    db.shipment.findMany.mockResolvedValue([]);

    await request(app).get("/api/shipments/reports/summary?carrier=Unassigned").set(as(FAKE_ADMIN));
    await request(app).get("/api/shipments/reports/summary?carrier=dhl").set(as(FAKE_ADMIN));

    expect(db.shipment.findMany.mock.calls[0][0].where.AND[1]).toEqual({ carrier: null });
    expect(db.shipment.findMany.mock.calls[1][0].where.AND[1]).toEqual({ carrier: { equals: "dhl", mode: "insensitive" } });
  });

  it("limits staff to their assigned shipments and refuses clients", async () => {
    db.shipment.findMany.mockResolvedValue([]);

    const staff = await request(app).get("/api/shipments/reports/summary").set(as(FAKE_STAFF));
    const client = await request(app).get("/api/shipments/reports/summary").set(as(FAKE_CLIENT));

    expect(staff.body.data.scope).toBe("mine");
    expect(staff.body.data.totals.onTimeRate).toBe(0);
    expect(db.shipment.findMany.mock.calls[0][0].where.AND[0]).toEqual({ assignedToId: FAKE_STAFF.id });
    expect(client.status).toBe(403);
  });
});

describe("GET /api/shipments/reports/history", () => {
  it("pages status and delay events newest first, scoped for staff", async () => {
    db.shipmentEvent.count.mockResolvedValue(1);
    db.shipmentEvent.findMany.mockResolvedValue([
      { id: 4, at: local(10), type: "status_change", fromStatus: "shipped", toStatus: "delivered", note: null, shipment: { id: 1, shipmentNumber: "SHP-2026-0001" }, user: userRef(3) },
    ]);

    const res = await request(app).get("/api/shipments/reports/history?status=delivered&from=2026-11-01&per_page=5").set(as(FAKE_STAFF));

    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ type: "status_change", shipment: { shipmentNumber: "SHP-2026-0001" }, user: { id: 3 } });
    expect(res.body.meta).toEqual({ current_page: 1, per_page: 5, total: 1, last_page: 1 });
    const args = db.shipmentEvent.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({
      type: { in: ["status_change", "delay_flagged", "delay_cleared"] },
      shipment: { assignedToId: FAKE_STAFF.id },
      toStatus: "delivered",
    });
    expect(args.orderBy).toEqual([{ at: "desc" }, { id: "desc" }]);
  });

  it("refuses clients", async () => {
    const res = await request(app).get("/api/shipments/reports/history").set(as(FAKE_CLIENT));
    expect(res.status).toBe(403);
  });
});
