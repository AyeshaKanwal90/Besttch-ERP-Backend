import { clearPermissionCache } from "../../src/services/permissions.service";
import { api, createProduct, createWarehouse, prisma, resetDatabase, type TestUsers } from "./helpers";

let users: TestUsers;
let warehouse: { id: number };
let product: { id: number; barcode: string };

beforeEach(async () => {
  users = await resetDatabase();
  warehouse = await createWarehouse(users.admin, "MAIN");
  product = await createProduct(users.admin, { unitPrice: 10 });
});

afterAll(async () => {
  await prisma.$disconnect();
});

/** Adds units directly as an admin; returns them oldest first. */
async function stock(n: number) {
  for (let i = 0; i < n; i++) {
    const res = await api(users.admin).post("/items", { barcode: product.barcode, warehouseId: warehouse.id });
    expect(res.status).toBe(201);
  }
  return prisma.item.findMany({ where: { productId: product.id }, orderBy: { id: "asc" } });
}

async function approve(adjustmentId: number) {
  const res = await api(users.admin).post(`/stock-adjustments/${adjustmentId}/approve`);
  expect(res.status).toBe(200);
}

async function grant(roleName: string, permission: string, on: boolean) {
  const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
  const perm = await prisma.permission.findUniqueOrThrow({ where: { name: permission } });
  if (on) await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: perm.id } });
  else await prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId: role.id, permissionId: perm.id } } });
  clearPermissionCache();
}

describe("staff Add Item", () => {
  it("creates a pending receive instead of an item", async () => {
    const res = await api(users.staff).post("/items", {
      barcode: product.barcode,
      warehouseId: warehouse.id,
      serialNumber: "SN-1",
      itemName: "Front desk unit",
    });

    expect(res.status).toBe(202);
    expect(res.body.message).toBe("Sent for approval");
    expect(res.body.data.pending).toBe(true);
    expect(res.body.data.adjustment).toMatchObject({
      type: "receive",
      status: "pending",
      requestedBy: { id: users.ids.staff },
      note: "Item name: Front desk unit",
      lines: [expect.objectContaining({ quantity: 1, serials: ["SN-1"] })],
    });
    expect(await prisma.item.count()).toBe(0);
    expect(await prisma.stockMovement.count()).toBe(0);

    await approve(res.body.data.adjustment.id);
    const item = await prisma.item.findFirstOrThrow();
    expect(item).toMatchObject({ serialNumber: "SN-1", status: "in_stock", warehouseId: warehouse.id });
    expect(item.price.toString()).toBe("10");
  });

  it("still refuses unknown barcodes", async () => {
    const res = await api(users.staff).post("/items", { barcode: "NOPE", warehouseId: warehouse.id, productName: "X" });
    expect(res.status).toBe(403);
    expect(res.body.message).toBe("Product not found - ask an admin to add it");
    expect(await prisma.stockAdjustment.count()).toBe(0);
  });

  it("goes straight to stock for admins", async () => {
    const res = await api(users.admin).post("/items", { barcode: product.barcode, warehouseId: warehouse.id });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe("in_stock");
  });

  it("is direct for any role given items.create_direct", async () => {
    await grant("staff", "items.create_direct", true);
    const res = await api(users.staff).post("/items", { barcode: product.barcode, warehouseId: warehouse.id });
    expect(res.status).toBe(201);
  });

  it("is refused for a role that can neither add directly nor submit requests", async () => {
    await grant("staff", "stock_adjustments.submit", false);
    const res = await api(users.staff).post("/items", { barcode: product.barcode, warehouseId: warehouse.id });
    expect(res.status).toBe(403);
  });
});

describe("staff damage / remove / return", () => {
  it("requests damage for exactly the chosen unit", async () => {
    const [older, chosen] = await stock(2);

    const res = await api(users.staff).post(`/items/${chosen.id}/damage`, { note: "Cracked screen" });
    expect(res.status).toBe(202);
    expect(res.body.data.adjustment).toMatchObject({
      type: "damage",
      note: "Cracked screen",
      lines: [expect.objectContaining({ quantity: 1, itemIds: [chosen.id] })],
    });
    expect((await prisma.item.findUniqueOrThrow({ where: { id: chosen.id } })).status).toBe("in_stock");

    // Only one open request per item.
    const again = await api(users.staff).post(`/items/${chosen.id}/damage`);
    expect(again.status).toBe(422);
    expect(again.body.message).toMatch(/already has a request/);

    await approve(res.body.data.adjustment.id);
    // The chosen unit, not the oldest one, is damaged.
    expect((await prisma.item.findUniqueOrThrow({ where: { id: chosen.id } })).status).toBe("damaged");
    expect((await prisma.item.findUniqueOrThrow({ where: { id: older.id } })).status).toBe("in_stock");
  });

  it("requests removal as a correction of -1", async () => {
    const [item] = await stock(1);

    const res = await api(users.staff).post(`/items/${item.id}/remove`);
    expect(res.status).toBe(202);
    expect(res.body.data.adjustment).toMatchObject({ type: "correction", lines: [expect.objectContaining({ quantity: -1 })] });

    await approve(res.body.data.adjustment.id);
    expect((await prisma.item.findUniqueOrThrow({ where: { id: item.id } })).status).toBe("removed");
  });

  it("requests a return of a sold unit", async () => {
    const [item] = await stock(1);
    // Selling stays direct for staff.
    const sold = await api(users.staff).post(`/items/${item.id}/sell`);
    expect(sold.status).toBe(200);

    const res = await api(users.staff).post(`/items/${item.id}/return`);
    expect(res.status).toBe(202);
    await approve(res.body.data.adjustment.id);
    expect((await prisma.item.findUniqueOrThrow({ where: { id: item.id } })).status).toBe("in_stock");
  });

  it("checks the item's state before sending a request", async () => {
    const [item] = await stock(1);
    expect((await api(users.staff).post(`/items/${item.id}/return`)).status).toBe(422);
    await api(users.staff).post(`/items/${item.id}/sell`);
    expect((await api(users.staff).post(`/items/${item.id}/damage`)).status).toBe(422);
    expect((await api(users.staff).post("/items/9999/damage")).status).toBe(404);
  });

  it("fails approval cleanly if the unit changed in the meantime", async () => {
    const [item] = await stock(1);
    const request = (await api(users.staff).post(`/items/${item.id}/damage`)).body.data.adjustment;
    await api(users.admin).post(`/items/${item.id}/sell`);

    const res = await api(users.admin).post(`/stock-adjustments/${request.id}/approve`);
    expect(res.status).toBe(422);
    expect((await prisma.stockAdjustment.findUniqueOrThrow({ where: { id: request.id } })).status).toBe("pending");
  });

  it("stays direct for admins", async () => {
    const [item] = await stock(1);
    const res = await api(users.admin).post(`/items/${item.id}/damage`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("damaged");
  });
});
