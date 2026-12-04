import { Prisma } from "@prisma/client";

/**
 * Mocked Prisma for the orders / invoices / accounts route tests:
 *
 *   jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());
 *
 * $queryRaw answers the number sequence upsert with last_value 1 unless a
 * test says otherwise.
 */
const MODELS = [
  "company",
  "contact",
  "product",
  "item",
  "warehouse",
  "order",
  "orderLine",
  "invoice",
  "invoiceLine",
  "invoiceStatusHistory",
  "payment",
  "setting",
  "stockMovement",
  "user",
  "rolePermission",
  "shipment",
  "shipmentItem",
  "shipmentEvent",
  "supportTicket",
  "supportMessage",
  "role",
  "lead",
  "deal",
  "category",
  "activity",
  "stockAdjustment",
  "loginEvent",
  "auditLog",
];
const METHODS = [
  "findMany",
  "findFirst",
  "findUnique",
  "findUniqueOrThrow",
  "count",
  "create",
  "createMany",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
  "groupBy",
  "aggregate",
];

export function erpPrismaMock() {
  const prisma: Record<string, any> = {};
  for (const model of MODELS) {
    prisma[model] = Object.fromEntries(METHODS.map((method) => [method, jest.fn()]));
  }
  prisma.$queryRaw = jest.fn();
  prisma.$executeRaw = jest.fn();
  prisma.$transaction = jest.fn((arg: unknown) =>
    typeof arg === "function" ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[])
  );
  return { prisma };
}

export type MockModel = Record<string, jest.Mock>;
export type MockPrisma = Record<string, MockModel> & {
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
  $executeRaw: jest.Mock;
};

export function resetErpMocks(db: MockPrisma) {
  for (const model of MODELS) {
    Object.values(db[model]).forEach((fn) => fn.mockReset());
  }
  db.$queryRaw.mockReset();
  db.$queryRaw.mockResolvedValue([{ last_value: 1 }]);
  db.$executeRaw.mockReset();
  db.$executeRaw.mockResolvedValue(1);
  db.$transaction.mockClear();
  // No business settings stored: the defaults apply.
  db.setting.findUnique.mockResolvedValue(null);
}

const NOW = new Date("2026-11-20T10:00:00.000Z");
const D = (value: number | string) => new Prisma.Decimal(value);

export const userRef = (id: number, name = `User ${id}`) => ({ id, name, email: `user${id}@besttech.com` });

export function orderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    orderNumber: "ORD-2026-0001",
    status: "draft",
    notes: null,
    subtotal: D("2397.00"),
    companyId: 1,
    contactId: 1,
    confirmedAt: null,
    fulfilledAt: null,
    cancelledAt: null,
    cancelReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    company: { id: 1, name: "Northwind" },
    contact: { id: 1, firstName: "Maria", lastName: "Lopez", email: "maria@northwind.test" },
    createdBy: userRef(2),
    invoices: [],
    shipments: [],
    _count: { lines: 2 },
    lines: [
      {
        id: 11,
        productId: 5,
        quantity: 2,
        unitPrice: D("1149.00"),
        lineTotal: D("2298.00"),
        itemIds: [],
        product: { id: 5, sku: "LAP-1", name: "Laptop" },
      },
      {
        id: 12,
        productId: 6,
        quantity: 1,
        unitPrice: D("99.00"),
        lineTotal: D("99.00"),
        itemIds: [],
        product: { id: 6, sku: "MOU-1", name: "Mouse" },
      },
    ],
    ...overrides,
  };
}

export function invoiceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    number: null,
    status: "draft",
    currency: "USD",
    companyId: 1,
    orderId: null,
    contactId: 1,
    issueDate: new Date("2026-11-20T00:00:00.000Z"),
    dueDate: new Date("2099-12-20T00:00:00.000Z"),
    subtotal: D("100.00"),
    taxRate: D("8.25"),
    tax: D("8.25"),
    total: D("108.25"),
    amountPaid: D("0.00"),
    notes: null,
    sentAt: null,
    paidAt: null,
    cancelledAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    company: { id: 1, name: "Northwind", email: "billing@northwind.test", phone: null, address: "1 Main St" },
    contact: { id: 1, firstName: "Maria", lastName: "Lopez", email: "maria@northwind.test" },
    order: null,
    createdBy: userRef(2),
    lines: [
      {
        id: 21,
        productId: null,
        description: "Consulting",
        quantity: D("2.00"),
        unitPrice: D("50.00"),
        lineTotal: D("100.00"),
        product: null,
      },
    ],
    payments: [],
    history: [{ id: 1, fromStatus: null, toStatus: "draft", note: null, user: userRef(2), createdAt: NOW }],
    _count: { lines: 1 },
    ...overrides,
  };
}
