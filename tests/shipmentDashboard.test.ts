jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { getDashboardStats } from "../src/services/shipmentReports.service";
import { MockPrisma, resetErpMocks } from "./helpers/erp";
import { shipmentRow } from "./helpers/logistics";

const db = prisma as unknown as MockPrisma;
const actor = (...permissions: string[]) => ({ id: 3, permissions: new Set(permissions) });

beforeEach(() => {
  resetErpMocks(db);
  db.shipment.count
    .mockResolvedValueOnce(2) // in transit
    .mockResolvedValueOnce(5) // delivered this month
    .mockResolvedValueOnce(1) // delayed
    .mockResolvedValueOnce(3) // pending
    .mockResolvedValueOnce(4); // packed
  db.shipment.findMany.mockResolvedValue([shipmentRow()]);
});

describe("dashboard logistics block", () => {
  it("counts every shipment for admins, with the 5 newest", async () => {
    const block = await getDashboardStats(actor("dashboard.view", "shipments.view"));

    expect(block).toMatchObject({ inTransit: 2, deliveredThisMonth: 5, delayed: 1, pending: 3, packed: 4 });
    expect(block!.recentShipments[0]).toMatchObject({ shipmentNumber: "SHP-2026-0001", itemCount: 2 });
    const counts = db.shipment.count.mock.calls.map((call) => call[0].where.AND);
    expect(counts[0]).toEqual([{}, { status: "shipped" }]);
    expect(counts[2]).toEqual([{}, { isDelayed: true, status: { not: "delivered" } }]);
    expect(counts[1][1].deliveredAt.gte.getDate()).toBe(1);
    expect(db.shipment.findMany.mock.calls[0][0]).toMatchObject({ take: 5, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  });

  it("scopes staff to their assigned shipments", async () => {
    await getDashboardStats(actor("dashboard.view", "shipments.view.assigned"));

    expect(db.shipment.count.mock.calls[0][0].where.AND[0]).toEqual({ assignedToId: 3 });
    expect(db.shipment.findMany.mock.calls[0][0].where).toEqual({ assignedToId: 3 });
  });

  it("is null without any shipments view permission", async () => {
    expect(await getDashboardStats(actor("dashboard.view", "orders.view"))).toBeNull();
    expect(db.shipment.count).not.toHaveBeenCalled();
  });
});
