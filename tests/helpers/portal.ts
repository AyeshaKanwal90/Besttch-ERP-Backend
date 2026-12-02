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
