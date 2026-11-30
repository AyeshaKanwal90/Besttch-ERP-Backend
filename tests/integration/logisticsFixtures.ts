import { api, prisma, type TestUsers } from "./helpers";

/** Fixtures shared by the logistics integration tests. */

export interface World {
  companyId: number;
  otherCompanyId: number;
  warehouseId: number;
  productId: number;
}

export async function buildWorld(): Promise<World> {
  const company = await prisma.company.create({ data: { name: "Northwind" } });
  const other = await prisma.company.create({ data: { name: "Globex" } });
  const warehouse = await prisma.warehouse.create({ data: { name: "Main", code: "MAIN" } });
  const product = await prisma.product.create({
    data: { sku: "LAP-1", barcode: "BC-LAP-1", name: "Laptop", unit: "piece", unitPrice: 50 },
  });
  return { companyId: company.id, otherCompanyId: other.id, warehouseId: warehouse.id, productId: product.id };
}

/** `count` in-stock items, oldest first, with serials SN-1, SN-2, ... */
export async function addStock(world: World, count: number, from = 1) {
  const ids: number[] = [];
  for (let n = from; n < from + count; n++) {
    const item = await prisma.item.create({
      data: {
        itemCode: `BT-${n}`,
        serialNumber: `SN-${n}`,
        price: 50,
        productId: world.productId,
        warehouseId: world.warehouseId,
        createdAt: new Date(Date.UTC(2026, 0, n)),
      },
    });
    ids.push(item.id);
  }
  return ids;
}

async function expectStatus(res: { status: number; body: unknown }, status: number) {
  if (res.status !== status) throw new Error(`Expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
}

/** An order through the API, taken to `status`. */
export async function makeOrder(
  users: TestUsers,
  world: World,
  options: { quantity?: number; unitPrice?: number; status?: "draft" | "confirmed" | "fulfilled" | "cancelled"; companyId?: number } = {}
) {
  const admin = api(users.admin);
  const created = await admin.post("/orders", {
    companyId: options.companyId ?? world.companyId,
    lines: [{ productId: world.productId, quantity: options.quantity ?? 2, unitPrice: options.unitPrice ?? 75 }],
  });
  await expectStatus(created, 201);
  const id = created.body.data.id as number;
  const status = options.status ?? "confirmed";
  if (status !== "draft") await expectStatus(await admin.post(`/orders/${id}/confirm`), 200);
  if (status === "fulfilled") await expectStatus(await admin.post(`/orders/${id}/fulfil`), 200);
  if (status === "cancelled") await expectStatus(await admin.post(`/orders/${id}/cancel`), 200);
  return id;
}

export async function makeShipment(users: TestUsers, orderId: number, body: Record<string, unknown> = {}) {
  const res = await api(users.admin).post("/shipments", { orderId, ...body });
  await expectStatus(res, 201);
  return res.body.data as { id: number; shipmentNumber: string; items: { item: { id: number } }[]; stockOnShip: boolean };
}

/** Moves a pending shipment forward through each status up to `to`, as admin (carrier UPS when shipping). */
export async function advance(users: TestUsers, shipmentId: number, to: "packed" | "shipped" | "delivered") {
  const flow = ["packed", "shipped", "delivered"];
  for (const status of flow.slice(0, flow.indexOf(to) + 1)) {
    const body = status === "shipped" ? { status, carrier: "UPS" } : { status };
    const res = await api(users.admin).patch(`/shipments/${shipmentId}/status`, body);
    await expectStatus(res, 200);
  }
}
