import { DEFAULT_ROLE_PERMISSIONS } from "../../src/constants/permissions";
import { clearPermissionCache } from "../../src/services/permissions.service";

/**
 * Helpers for the client portal route tests (on the ERP Prisma mock).
 * FAKE_CLIENT (user 4) is linked through contact 9 to company 7.
 */
export const PORTAL_COMPANY_ID = 7;

export function linkedContact(overrides: Record<string, unknown> = {}) {
  return {
    id: 9,
    firstName: "Noah",
    lastName: "Williams",
    phone: "+1-555-0211",
    jobTitle: "Office Manager",
    companyId: PORTAL_COMPANY_ID,
    company: { deletedAt: null },
    ...overrides,
  };
}

/** Default permissions, minus `revoked` for the client role. */
export function useClientPermissionsWithout(findMany: jest.Mock, ...revoked: string[]) {
  clearPermissionCache();
  findMany.mockImplementation(async (args: { where: { role: { name: string } } }) =>
    (DEFAULT_ROLE_PERMISSIONS[args.where.role.name] ?? [])
      .filter((name) => args.where.role.name !== "client" || !revoked.includes(name))
      .map((name) => ({ permission: { name } }))
  );
}

/** Keys of an object, sorted, for exact shape assertions. */
export const keys = (value: object) => Object.keys(value).sort();

const NOW = new Date("2026-11-20T10:00:00.000Z");
const author = (id: number, name: string, role: string) => ({ id, name, email: `user${id}@test.local`, role: { name: role } });
export const CLIENT_AUTHOR = author(4, "Noah Williams", "client");
export const STAFF_AUTHOR = author(3, "Diego Fernandez", "staff");

/** A support ticket shaped like ticketSelect / ticketDetailSelect (pass `messages`). */
export function ticketRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    ticketNumber: "REQ-2026-0001",
    subject: "Invoice question",
    status: "open",
    companyId: PORTAL_COMPANY_ID,
    lastMessageAt: NOW,
    closedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    company: { id: PORTAL_COMPANY_ID, name: "Initech" },
    contact: { id: 9, firstName: "Noah", lastName: "Williams" },
    createdBy: { id: 4, name: "Noah Williams", email: "client@clientmail.com" },
    closedBy: null,
    _count: { messages: 1 },
    messages: [{ id: 1, body: "Why is INV-2026-0003 overdue?", createdAt: NOW, author: CLIENT_AUTHOR }],
    ...overrides,
  };
}
