import { Request } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { PermissionName } from "../constants/permissions";
import { ROLES } from "../constants/roles";
import { ApiError } from "../utils/ApiError";
import { getRolePermissions } from "./permissions.service";

/**
 * Who is asking, and what their role lets them do in the CRM.
 *
 * Every record type has an "all records" permission (e.g. crm.leads.view)
 * and a scoped one (crm.leads.view.assigned). Without the first, a user
 * only sees records assigned to or owned by them:
 *
 *   Contact  ownerId = me
 *   Company  ownerId = me, or one of its contacts is mine, or one of its deals is assigned to me
 *   Lead     assignedToId = me
 *   Deal     assignedToId = me
 *   Task     assignedToId = me
 *
 * Records outside the scope answer 404, never 403, so their existence
 * isn't leaked. Archived (soft deleted) records are left out everywhere
 * unless a list explicitly asks for them.
 */
export interface CrmActor {
  id: number;
  permissions: Set<string>;
}

export async function crmActor(req: Request): Promise<CrmActor> {
  if (!req.user) throw ApiError.unauthorized();
  return { id: req.user.id, permissions: await getRolePermissions(req.user.roleName) };
}

export function can(actor: CrmActor, ...permissions: PermissionName[]): boolean {
  return permissions.some((permission) => actor.permissions.has(permission));
}

export interface ScopeOptions {
  /** Match archived records instead of live ones. */
  archived?: boolean;
  /** Match live and archived records (permanent delete). */
  includeArchived?: boolean;
}

// Matches nothing: the user has neither the all-records nor the scoped permission.
const NOTHING = { id: -1 } as const;

function archivedFilter(options: ScopeOptions): { deletedAt?: Prisma.DateTimeNullableFilter | null } {
  if (options.includeArchived) return {};
  return { deletedAt: options.archived ? { not: null } : null };
}

export function contactScope(actor: CrmActor, options: ScopeOptions = {}): Prisma.ContactWhereInput {
  const base = archivedFilter(options);
  if (can(actor, "crm.contacts.view")) return base;
  if (can(actor, "crm.contacts.view.assigned")) return { ...base, ownerId: actor.id };
  return { ...base, ...NOTHING };
}

export function companyScope(actor: CrmActor, options: ScopeOptions = {}): Prisma.CompanyWhereInput {
  const base = archivedFilter(options);
  if (can(actor, "crm.contacts.view")) return base;
  if (can(actor, "crm.contacts.view.assigned")) {
    return {
      ...base,
      OR: [
        { ownerId: actor.id },
        { contacts: { some: { ownerId: actor.id, deletedAt: null } } },
        { deals: { some: { assignedToId: actor.id, deletedAt: null } } },
      ],
    };
  }
  return { ...base, ...NOTHING };
}

export function leadScope(actor: CrmActor, options: ScopeOptions = {}): Prisma.LeadWhereInput {
  const base = archivedFilter(options);
  if (can(actor, "crm.leads.view")) return base;
  if (can(actor, "crm.leads.view.assigned")) return { ...base, assignedToId: actor.id };
  return { ...base, ...NOTHING };
}

export function dealScope(actor: CrmActor, options: ScopeOptions = {}): Prisma.DealWhereInput {
  const base = archivedFilter(options);
  if (can(actor, "crm.deals.view")) return base;
  if (can(actor, "crm.deals.view.assigned")) return { ...base, assignedToId: actor.id };
  return { ...base, ...NOTHING };
}

export function taskScope(actor: CrmActor, options: ScopeOptions = {}): Prisma.TaskWhereInput {
  const base = archivedFilter(options);
  if (can(actor, "crm.tasks.view")) return base;
  if (can(actor, "crm.tasks.view.assigned")) return { ...base, assignedToId: actor.id };
  return { ...base, ...NOTHING };
}

/** `archived=true` lists are for users who can manage that record type. */
export function assertCanListArchived(actor: CrmActor, archived: boolean, manage: PermissionName) {
  if (archived && !can(actor, manage)) {
    throw ApiError.forbidden("You do not have permission to view archived records");
  }
}

/** `?permanent=true` deletes need the super-admin-only crm.delete_permanent. */
export function assertCanDeletePermanently(actor: CrmActor, permanent: boolean) {
  if (permanent && !can(actor, "crm.delete_permanent")) {
    throw ApiError.forbidden("Only a Super Admin can permanently delete CRM records");
  }
}

export function pageMeta(page: number, perPage: number, total: number) {
  return { currentPage: page, perPage, total, lastPage: Math.max(1, Math.ceil(total / perPage)) };
}

export const INTERNAL_ROLES = [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.STAFF];

/** Owners and assignees must be active internal users (not clients). */
export async function assertAssignableUser(userId: number | null | undefined, field: string) {
  if (userId === null || userId === undefined) return;
  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null, status: "active", role: { name: { in: INTERNAL_ROLES } } },
    select: { id: true },
  });
  if (!user) {
    throw ApiError.unprocessable("Validation failed", { [field]: ["Choose an active staff or admin user"] });
  }
}

export function notFound(type: string): never {
  throw ApiError.notFound(`${type} not found`);
}

/** Active internal users that CRM records can be assigned to, by name. */
export async function listAssignees() {
  const users = await prisma.user.findMany({
    where: { deletedAt: null, status: "active", role: { name: { in: INTERNAL_ROLES } } },
    select: { id: true, name: true, email: true, role: { select: { name: true } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return users.map(({ role, ...user }) => ({ ...user, role: role.name }));
}
