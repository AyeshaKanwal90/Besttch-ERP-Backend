import { Prisma } from "@prisma/client";

/**
 * Mocked Prisma for the CRM route tests. Use it from jest.mock:
 *
 *   jest.mock("../src/config/prisma", () => require("./helpers/crm").crmPrismaMock());
 */
const MODELS = ["company", "contact", "lead", "deal", "task", "activity", "user", "rolePermission", "auditLog"];
const METHODS = [
  "findMany",
  "findFirst",
  "findUnique",
  "findUniqueOrThrow",
  "count",
  "create",
  "update",
  "updateMany",
  "delete",
  "groupBy",
  "aggregate",
];

export function crmPrismaMock() {
  const prisma: Record<string, any> = {};
  for (const model of MODELS) {
    prisma[model] = Object.fromEntries(METHODS.map((method) => [method, jest.fn()]));
  }
  // Interactive transactions run the callback against the same mocks;
  // array transactions just await each query.
  prisma.$transaction = jest.fn((arg: unknown) =>
    typeof arg === "function" ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[])
  );
  return { prisma };
}

export type MockModel = Record<string, jest.Mock>;
export type MockPrisma = Record<string, MockModel> & { $transaction: jest.Mock };

/** Resets every model mock (sessions and permissions are set up again by the caller). */
export function resetCrmMocks(db: MockPrisma) {
  for (const model of MODELS) {
    Object.values(db[model]).forEach((fn) => fn.mockReset());
  }
  db.$transaction.mockClear();
}

const NOW = new Date("2026-11-20T10:00:00.000Z");

export const userRef = (id: number, name = `User ${id}`) => ({ id, name, email: `user${id}@besttech.com` });

export function companyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: "Northwind",
    industry: "Retail",
    email: "hello@northwind.test",
    phone: null,
    address: null,
    website: null,
    notes: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    owner: userRef(2),
    _count: { contacts: 2, deals: 1 },
    deals: [{ value: new Prisma.Decimal(1500) }, { value: new Prisma.Decimal(250.5) }],
    ...overrides,
  };
}

export function contactRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    firstName: "Maria",
    lastName: "Lopez",
    email: "maria@northwind.test",
    phone: null,
    jobTitle: "Buyer",
    notes: null,
    ownerId: 3,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    company: { id: 1, name: "Northwind", deletedAt: null },
    owner: userRef(3),
    user: null,
    _count: { deals: 1, tasks: 2 },
    ...overrides,
  };
}

export function leadRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: "Sam Carter",
    email: "sam@acme.test",
    phone: null,
    companyName: "Acme",
    service: "Website",
    message: null,
    source: "website",
    status: "new",
    notes: null,
    lostReason: null,
    assignedToId: 3,
    convertedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    assignedTo: userRef(3),
    convertedContact: null,
    convertedDeal: null,
    ...overrides,
  };
}

export function dealRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    title: "Acme - Website",
    value: new Prisma.Decimal(5000),
    stage: "qualified",
    position: 0,
    expectedCloseDate: null,
    notes: null,
    lostReason: null,
    closedAt: null,
    assignedToId: 3,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    company: { id: 1, name: "Acme", deletedAt: null },
    contact: { id: 1, firstName: "Sam", lastName: "Carter", deletedAt: null },
    lead: null,
    assignedTo: userRef(3),
    ...overrides,
  };
}

export function taskRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    title: "Call back",
    description: null,
    dueAt: null,
    status: "open",
    priority: "normal",
    completedAt: null,
    assignedToId: 3,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    assignedTo: userRef(3),
    createdBy: userRef(2),
    contact: null,
    company: null,
    lead: null,
    deal: null,
    ...overrides,
  };
}

export function activityRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    type: "note",
    body: "Spoke to the buyer",
    occurredAt: NOW,
    meta: null,
    createdAt: NOW,
    user: userRef(3),
    contact: null,
    company: null,
    lead: { id: 1, name: "Sam Carter", deletedAt: null },
    deal: null,
    ...overrides,
  };
}
