import { userRef } from "./erp";

/**
 * Rows shaped like the shipment selects, for the logistics route tests
 * (which use the ERP Prisma mock from ./erp).
 */
const NOW = new Date("2026-11-20T10:00:00.000Z");

export function shipmentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    shipmentNumber: "SHP-2026-0001",
    status: "pending",
    orderId: 1,
    companyId: 1,
    carrier: "UPS",
    trackingNumber: "1Z999",
    assignedToId: 3,
    isDelayed: false,
    delayReason: null,
    expectedDeliveryAt: new Date("2099-01-10T00:00:00.000Z"),
    shippedAt: null,
    deliveredAt: null,
    notes: null,
    stockOnShip: true,
    createdAt: NOW,
    updatedAt: NOW,
    order: { id: 1, orderNumber: "ORD-2026-0001", status: "confirmed" },
    company: { id: 1, name: "Northwind" },
    assignedTo: userRef(3, "Staff"),
    createdBy: userRef(2, "Admin"),
    _count: { items: 2 },
    warehouse: null,
    items: [
      { id: 1, item: { id: 31, itemCode: "BT-31", serialNumber: "SN-31", status: "in_stock" }, product: { id: 5, sku: "LAP-1", name: "Laptop" } },
      { id: 2, item: { id: 32, itemCode: "BT-32", serialNumber: null, status: "in_stock" }, product: { id: 5, sku: "LAP-1", name: "Laptop" } },
    ],
    ...overrides,
  };
}

export function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    type: "created",
    fromStatus: null,
    toStatus: "pending",
    note: null,
    at: NOW,
    user: userRef(2, "Admin"),
    ...overrides,
  };
}
