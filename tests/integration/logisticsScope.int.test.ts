import { api, prisma, resetDatabase, type TestUsers } from "./helpers";
import { addStock, advance, buildWorld, makeOrder, makeShipment, type World } from "./logisticsFixtures";

let users: TestUsers;
let world: World;

beforeEach(async () => {
  users = await resetDatabase();
  world = await buildWorld();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("scoping", () => {
  async function twoShipments() {
    await addStock(world, 4);
    const mine = await makeShipment(users, await makeOrder(users, world), { assignedToId: users.ids.staff, carrier: "UPS" });
    const other = await makeShipment(users, await makeOrder(users, world, { companyId: world.otherCompanyId }), { carrier: "DHL" });
    return { mine, other };
  }

  it("shows staff only their assigned shipments and lets them edit only notes, tracking and carrier", async () => {
    const { mine, other } = await twoShipments();
    const staff = api(users.staff);

    const list = await staff.get("/shipments");
    expect(list.body.data.map((s: { id: number }) => s.id)).toEqual([mine.id]);
    expect((await staff.get(`/shipments/${other.id}`)).status).toBe(404);
    expect((await staff.get(`/shipments/${other.id}/timeline`)).status).toBe(404);
    expect((await staff.patch(`/shipments/${other.id}`, { notes: "x" })).status).toBe(404);
    expect((await staff.patch(`/shipments/${other.id}/status`, { status: "packed" })).status).toBe(404);
    expect((await staff.post(`/shipments/${other.id}/notes`, { note: "x" })).status).toBe(404);

    const board = await staff.get("/shipments/board");
    expect(board.body.data.columns[0]).toMatchObject({ status: "pending", count: 1 });
    expect((await staff.get("/shipments/carriers")).body.data).toEqual(["UPS"]);

    const ok = await staff.patch(`/shipments/${mine.id}`, { notes: "Ring the bell", trackingNumber: "1Z9", carrier: "FedEx" });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ notes: "Ring the bell", trackingNumber: "1Z9", carrier: "FedEx" });
    expect((await staff.patch(`/shipments/${mine.id}`, { assignedToId: users.ids.admin })).status).toBe(403);
    expect((await staff.patch(`/shipments/${mine.id}`, { expectedDeliveryAt: "2026-12-24" })).status).toBe(403);
    expect((await staff.post("/shipments", { orderId: 1 })).status).toBe(403);
    expect((await staff.delete(`/shipments/${mine.id}`)).status).toBe(403);

    const delay = await staff.post(`/shipments/${mine.id}/delay`, { isDelayed: true, reason: "Truck broke down" });
    expect(delay.body.data).toMatchObject({ isDelayed: true, delayReason: "Truck broke down" });
    expect((await staff.get("/shipments?delayed=true")).body.data).toHaveLength(1);
  });

  it("shows a client only their company's shipments, in the client shape", async () => {
    const { mine, other } = await twoShipments();
    const client = api(users.client);

    const before = await client.get("/shipments");
    expect(before.status).toBe(200);
    expect(before.body.data).toEqual([]);

    await prisma.contact.create({ data: { firstName: "Noah", companyId: world.companyId, userId: users.ids.client } });
    await api(users.admin).post(`/shipments/${mine.id}/notes`, { note: "Internal: fragile" });
    await advance(users, mine.id, "packed");

    const list = await client.get("/shipments");
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toEqual({
      id: mine.id,
      shipmentNumber: mine.shipmentNumber,
      status: "packed",
      carrier: "UPS",
      trackingNumber: null,
      expectedDeliveryAt: null,
      shippedAt: null,
      deliveredAt: null,
      isDelayed: false,
      order: { orderNumber: expect.stringMatching(/^ORD-/) },
    });
    const detail = await client.get(`/shipments/${mine.id}`);
    expect(detail.body.data.items).toBeUndefined();
    expect((await client.get(`/shipments/${other.id}`)).status).toBe(404);

    const timeline = await client.get(`/shipments/${mine.id}/timeline`);
    expect(timeline.body.data).toEqual([expect.objectContaining({ type: "status_change", toStatus: "packed", note: null, user: null })]);

    expect((await client.get("/shipments/board")).status).toBe(403);
    expect((await client.patch(`/shipments/${mine.id}`, { notes: "x" })).status).toBe(403);
    expect((await client.patch(`/shipments/${mine.id}/status`, { status: "shipped" })).status).toBe(403);
    expect((await client.get("/shipments/reports/summary")).status).toBe(403);
  });
});

describe("reports", () => {
  const DAY = 24 * 60 * 60 * 1000;

  it("computes the on-time rate, average transit days and the carrier breakdown", async () => {
    await addStock(world, 6);
    const shipments: Awaited<ReturnType<typeof makeShipment>>[] = [];
    for (let n = 0; n < 3; n++) {
      const shipment = await makeShipment(users, await makeOrder(users, world, { quantity: 1 }), { assignedToId: n === 2 ? users.ids.staff : null });
      await advance(users, shipment.id, "delivered");
      shipments.push(shipment);
    }
    const pending = await makeShipment(users, await makeOrder(users, world, { quantity: 1 }));

    const shippedAt = new Date(2026, 10, 2, 9);
    const set = (id: number, data: object) => prisma.shipment.update({ where: { id }, data });
    // UPS on time: 2 days in transit, delivered on the expected day.
    await set(shipments[0].id, { carrier: "UPS", shippedAt, deliveredAt: new Date(shippedAt.getTime() + 2 * DAY), expectedDeliveryAt: new Date(Date.UTC(2026, 10, 4)) });
    // UPS late: 4 days in transit, a day after the expected date, flagged.
    await set(shipments[1].id, { carrier: "UPS", isDelayed: true, shippedAt, deliveredAt: new Date(shippedAt.getTime() + 4 * DAY), expectedDeliveryAt: new Date(Date.UTC(2026, 10, 5)) });
    // DHL: 3 days in transit, no expected date.
    await set(shipments[2].id, { carrier: "DHL", shippedAt, deliveredAt: new Date(shippedAt.getTime() + 3 * DAY) });
    await set(pending.id, { carrier: null, isDelayed: true });

    const res = await api(users.admin).get("/shipments/reports/summary");

    expect(res.status).toBe(200);
    expect(res.body.data.scope).toBe("all");
    expect(res.body.data.totals).toMatchObject({
      created: 4,
      pending: 1,
      delivered: 3,
      inTransit: 0,
      delayed: 1,
      everDelayed: 2,
      onTimeRate: 0.5,
      avgTransitDays: 3,
    });
    expect(res.body.data.byCarrier).toEqual([
      { carrier: "UPS", shipments: 2, delivered: 2, onTime: 1, onTimeRate: 0.5, avgTransitDays: 3, delayed: 1 },
      { carrier: "DHL", shipments: 1, delivered: 1, onTime: 0, onTimeRate: 0, avgTransitDays: 3, delayed: 0 },
      { carrier: "Unassigned", shipments: 1, delivered: 0, onTime: 0, onTimeRate: 0, avgTransitDays: 0, delayed: 1 },
    ]);
    expect(res.body.data.byPeriod).toHaveLength(12);

    const team = await api(users.staff).get("/shipments/reports/summary");
    expect(team.body.data.scope).toBe("mine");
    expect(team.body.data.totals).toMatchObject({ created: 1, delivered: 1, avgTransitDays: 3 });

    const history = await api(users.admin).get("/shipments/reports/history?status=delivered");
    expect(history.body.meta.total).toBe(3);
    expect(history.body.data[0]).toMatchObject({ type: "status_change", toStatus: "delivered", shipment: { shipmentNumber: expect.any(String) } });
    const staffHistory = await api(users.staff).get("/shipments/reports/history");
    expect(staffHistory.body.data.every((e: { shipment: { id: number } }) => e.shipment.id === shipments[2].id)).toBe(true);

    const dashboard = await api(users.staff).get("/dashboard/stats");
    expect(dashboard.body.data.logistics).toMatchObject({ inTransit: 0, delayed: 0, pending: 0, packed: 0 });
    expect(dashboard.body.data.logistics.recentShipments.map((s: { id: number }) => s.id)).toEqual([shipments[2].id]);
  });
});
