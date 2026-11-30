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

const statuses = async (ids: number[]) =>
  (await prisma.item.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } })).map((item) => item.status);

describe("creating shipments", () => {
  it("picks unpicked in-stock items for confirmed orders and refuses a second shipment", async () => {
    const stock = await addStock(world, 4);
    const first = await makeOrder(users, world, { quantity: 2 });
    const second = await makeOrder(users, world, { quantity: 2 });

    const a = await makeShipment(users, first, { carrier: "UPS" });
    const b = await makeShipment(users, second);
    const again = await api(users.admin).post("/shipments", { orderId: first });

    expect(a.shipmentNumber).toBe(`SHP-${new Date().getFullYear()}-0001`);
    expect(b.shipmentNumber).toBe(`SHP-${new Date().getFullYear()}-0002`);
    expect(a.stockOnShip).toBe(true);
    // Oldest first, and the second shipment skips the items the first one holds.
    expect(a.items.map((row) => row.item.id)).toEqual(stock.slice(0, 2));
    expect(b.items.map((row) => row.item.id)).toEqual(stock.slice(2, 4));
    // Items stay in stock until shipped.
    expect(await statuses(stock)).toEqual(["in_stock", "in_stock", "in_stock", "in_stock"]);
    expect(again.status).toBe(409);
    expect(again.body.message).toBe(`Order already has shipment ${a.shipmentNumber}`);

    const events = await api(users.admin).get(`/shipments/${a.id}/timeline`);
    expect(events.body.data.map((e: { type: string }) => e.type)).toEqual(["created"]);
  });

  it("answers 422 with per-line errors when not enough unpicked stock is left", async () => {
    const stock = await addStock(world, 3);
    const first = await makeOrder(users, world, { quantity: 2 });
    const second = await makeOrder(users, world, { quantity: 1 });
    await makeShipment(users, first);
    await prisma.item.update({ where: { id: stock[2] }, data: { status: "removed" } });

    const res = await api(users.admin).post("/shipments", { orderId: second });

    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual({ "lines.0": ["Only 0 in stock"] });
    expect(await prisma.shipment.count()).toBe(1);
  });

  it("reuses the sold items of a fulfilled order", async () => {
    await addStock(world, 2);
    const orderId = await makeOrder(users, world, { status: "fulfilled" });
    const sold = (await prisma.orderLine.findFirstOrThrow({ where: { orderId } })).itemIds;

    const shipment = await makeShipment(users, orderId);

    expect(shipment.stockOnShip).toBe(false);
    expect(shipment.items.map((row) => row.item.id).sort()).toEqual([...sold].sort());
  });

  it.each(["draft", "cancelled"] as const)("refuses %s orders", async (status) => {
    await addStock(world, 2);
    const orderId = await makeOrder(users, world, { status });

    const res = await api(users.admin).post("/shipments", { orderId });

    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(new RegExp(`this one is ${status}`));
  });

  it("blocks order fulfil and cancel while the shipment is open, and deleting releases the items", async () => {
    await addStock(world, 2);
    const orderId = await makeOrder(users, world);
    const shipment = await makeShipment(users, orderId);

    const fulfil = await api(users.admin).post(`/orders/${orderId}/fulfil`);
    const cancel = await api(users.admin).post(`/orders/${orderId}/cancel`);
    const order = await api(users.admin).get(`/orders/${orderId}`);

    expect(fulfil.status).toBe(422);
    expect(fulfil.body.message).toBe(`This order ships with ${shipment.shipmentNumber}; mark the shipment shipped instead`);
    expect(cancel.status).toBe(422);
    expect(cancel.body.message).toBe("Delete the shipment first");
    expect(order.body.data.shipment).toEqual({ id: shipment.id, shipmentNumber: shipment.shipmentNumber, status: "pending" });

    expect((await api(users.admin).delete(`/shipments/${shipment.id}`)).status).toBe(200);
    expect(await prisma.shipmentItem.count()).toBe(0);
    expect((await api(users.admin).post(`/orders/${orderId}/fulfil`)).status).toBe(200);
  });
});

describe("shipping sells stock exactly once", () => {
  it("sells the picked items on shipped, with movements carrying orderId and shipmentId, and fulfils the order", async () => {
    const stock = await addStock(world, 2);
    const orderId = await makeOrder(users, world, { unitPrice: 75 });
    const shipment = await makeShipment(users, orderId);
    await advance(users, shipment.id, "packed");

    const noCarrier = await api(users.admin).patch(`/shipments/${shipment.id}/status`, { status: "shipped" });
    expect(noCarrier.status).toBe(422);
    expect(noCarrier.body.errors.carrier).toBeDefined();

    const shipped = await api(users.admin).patch(`/shipments/${shipment.id}/status`, { status: "shipped", carrier: "DHL", trackingNumber: "JD1" });
    expect(shipped.status).toBe(200);
    expect(shipped.body.data).toMatchObject({ status: "shipped", carrier: "DHL", trackingNumber: "JD1" });
    expect(shipped.body.data.shippedAt).not.toBeNull();

    const items = await prisma.item.findMany({ where: { id: { in: stock } } });
    expect(items.map((item) => [item.status, item.price.toString()])).toEqual([["sold", "75"], ["sold", "75"]]);
    const movements = await prisma.stockMovement.findMany({ where: { type: "out" } });
    expect(movements).toHaveLength(2);
    expect(movements.every((m) => m.reason === "sale" && m.orderId === orderId && m.shipmentId === shipment.id)).toBe(true);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } });
    expect(order.status).toBe("fulfilled");
    expect(order.fulfilledAt).not.toBeNull();
    expect([...order.lines[0].itemIds].sort()).toEqual([...stock].sort());

    // shipped -> packed -> shipped again must not sell a second time.
    const back = await api(users.admin).patch(`/shipments/${shipment.id}/status`, { status: "packed", note: "Came back to the depot" });
    expect(back.status).toBe(200);
    expect(await statuses(stock)).toEqual(["sold", "sold"]);
    const reship = await api(users.admin).patch(`/shipments/${shipment.id}/status`, { status: "shipped" });
    expect(reship.status).toBe(200);
    expect(await prisma.stockMovement.count({ where: { type: "out" } })).toBe(2);

    const timeline = await api(users.admin).get(`/shipments/${shipment.id}/timeline`);
    const backEvent = timeline.body.data.find((e: { fromStatus: string; toStatus: string }) => e.fromStatus === "shipped" && e.toStatus === "packed");
    expect(backEvent.note).toBe("Came back to the depot (stock was not restored)");
  });

  it("lets only one of two concurrent ship requests win", async () => {
    await addStock(world, 2);
    const shipment = await makeShipment(users, await makeOrder(users, world), { carrier: "UPS" });
    await advance(users, shipment.id, "packed");

    const results = await Promise.all([
      api(users.admin).patch(`/shipments/${shipment.id}/status`, { status: "shipped" }),
      api(users.admin).patch(`/shipments/${shipment.id}/status`, { status: "shipped" }),
    ]);

    const codes = results.map((res) => res.status).sort();
    expect(codes[0]).toBe(200);
    expect([409, 422]).toContain(codes[1]);
    expect(await prisma.stockMovement.count({ where: { shipmentId: shipment.id } })).toBe(2);
    expect(await prisma.shipmentEvent.count({ where: { shipmentId: shipment.id, toStatus: "shipped" } })).toBe(1);
  });

  it("does not touch stock when shipping a shipment of an already fulfilled order", async () => {
    await addStock(world, 2);
    const orderId = await makeOrder(users, world, { status: "fulfilled" });
    const before = await prisma.stockMovement.count({ where: { type: "out" } });
    const shipment = await makeShipment(users, orderId);

    await advance(users, shipment.id, "delivered");

    expect(await prisma.stockMovement.count({ where: { type: "out" } })).toBe(before);
    expect(await prisma.stockMovement.count({ where: { shipmentId: shipment.id } })).toBe(0);
  });

  it("refuses to ship when a picked item left stock, naming it, and changes nothing", async () => {
    const stock = await addStock(world, 2);
    const orderId = await makeOrder(users, world);
    const shipment = await makeShipment(users, orderId);
    await advance(users, shipment.id, "packed");
    await prisma.item.update({ where: { id: stock[1] }, data: { status: "damaged" } });

    const res = await api(users.admin).patch(`/shipments/${shipment.id}/status`, { status: "shipped", carrier: "UPS" });

    expect(res.status).toBe(422);
    expect(res.body.message).toBe("Item SN-2 is no longer in stock");
    expect((await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).status).toBe("packed");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("confirmed");
    expect(await statuses(stock)).toEqual(["in_stock", "damaged"]);
  });
});

describe("status moves", () => {
  it("moves forward one step at a time; back needs shipments.manage and a note", async () => {
    await addStock(world, 2);
    const orderId = await makeOrder(users, world);
    const shipment = await makeShipment(users, orderId, { assignedToId: users.ids.staff, carrier: "UPS" });
    const staff = api(users.staff);

    const skip = await staff.patch(`/shipments/${shipment.id}/status`, { status: "shipped" });
    expect(skip.status).toBe(422);

    for (const status of ["packed", "shipped", "delivered"]) {
      expect((await staff.patch(`/shipments/${shipment.id}/status`, { status })).status).toBe(200);
    }
    const delivered = await prisma.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
    expect(delivered.deliveredAt).not.toBeNull();

    const staffBack = await staff.patch(`/shipments/${shipment.id}/status`, { status: "shipped", note: "x" });
    const noNote = await api(users.admin).patch(`/shipments/${shipment.id}/status`, { status: "shipped" });
    const twoBack = await api(users.admin).patch(`/shipments/${shipment.id}/status`, { status: "packed", note: "x" });
    const back = await api(users.admin).patch(`/shipments/${shipment.id}/status`, { status: "shipped", note: "Delivered to the wrong dock" });

    expect([staffBack.status, noNote.status, twoBack.status, back.status]).toEqual([403, 422, 422, 200]);
    expect(back.body.data.deliveredAt).toBeNull();
    expect(await prisma.stockMovement.count({ where: { shipmentId: shipment.id } })).toBe(2);
  });
});
