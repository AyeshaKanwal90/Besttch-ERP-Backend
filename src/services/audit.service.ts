import { Prisma } from "@prisma/client";
import type { Request } from "express";
import { prisma } from "../config/prisma";
import { currentRequest } from "../utils/requestContext";
import { pageMeta } from "./crmAccess";
import { userRefSelect } from "./crmFormat";

type Db = Prisma.TransactionClient | typeof prisma;

/**
 * Append-only audit trail. `audit()` is called by the services that make
 * sensitive changes. Inside a transaction the entry is written by the
 * same transaction, so a rolled-back change leaves no entry (and a failed
 * entry rolls the change back). Outside one it runs after the change
 * succeeded and never fails the request: errors are logged.
 */

export const AUDIT_ACTIONS = [
  "role.permissions_updated",
  "user.created",
  "user.updated",
  "user.role_changed",
  "user.status_changed",
  "user.archived",
  "user.deleted_permanent",
  "invoice.issued",
  "invoice.sent",
  "invoice.cancelled",
  "invoice.deleted",
  "invoice.marked_overdue",
  "invoice.payment_recorded",
  "stock_adjustment.approved",
  "stock_adjustment.rejected",
  "portal.invited",
  "portal.linked",
  "portal.unlinked",
  "portal.invite_resent",
  "settings.business_updated",
  "settings.system_updated",
  "settings.logo_changed",
  "crm.deleted_permanent",
  "auth.password_reset",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditActor {
  id: number | null;
  email: string;
  ip?: string | null;
}

/**
 * Who did it: a request (its logged-in user), an explicit actor, a user
 * id, `null` for the system (jobs), or undefined for "the current
 * request's user" (system when there is no request).
 */
export type ActorRef = Request | AuditActor | number | null | undefined;

export interface AuditEntry {
  action: AuditAction;
  entityType: string;
  entityId?: string | number | null;
  summary: string;
  meta?: unknown;
}

const SYSTEM_EMAIL = "system";

function isRequest(value: object): value is Request {
  return "headers" in value && "method" in value;
}

function fromRequest(req: Request | undefined): AuditActor | null {
  if (!req?.user) return null;
  return { id: req.user.id, email: req.user.email, ip: req.ip ?? null };
}

async function resolveActor(db: Db, actor: ActorRef): Promise<AuditActor> {
  const req = currentRequest();
  if (actor === null) return { id: null, email: SYSTEM_EMAIL, ip: null };
  if (actor === undefined) return fromRequest(req) ?? { id: null, email: SYSTEM_EMAIL, ip: null };
  if (typeof actor === "number") {
    if (req?.user?.id === actor) return fromRequest(req)!;
    const user = await db.user.findUnique({ where: { id: actor }, select: { email: true } });
    return { id: actor, email: user?.email ?? `user #${actor}`, ip: req?.ip ?? null };
  }
  if (isRequest(actor)) return fromRequest(actor) ?? { id: null, email: SYSTEM_EMAIL, ip: actor.ip ?? null };
  return { ...actor, ip: actor.ip ?? req?.ip ?? null };
}

/** Dates, Decimals and the like as plain JSON. */
function toJson(meta: unknown): Prisma.InputJsonValue | undefined {
  if (meta === undefined || meta === null) return undefined;
  return JSON.parse(JSON.stringify(meta)) as Prisma.InputJsonValue;
}

export async function audit(db: Db, actor: ActorRef, entry: AuditEntry): Promise<void> {
  const inTransaction = db !== prisma;
  try {
    const who = await resolveActor(db, actor);
    await db.auditLog.create({
      data: {
        actorId: who.id,
        actorEmail: who.email.slice(0, 191),
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId === undefined || entry.entityId === null ? null : String(entry.entityId),
        summary: entry.summary.slice(0, 500),
        meta: toJson(entry.meta),
        ip: who.ip ? who.ip.slice(0, 64) : null,
      },
    });
  } catch (err) {
    if (inTransaction) throw err;
    console.error(`Failed to write the audit entry ${entry.action}:`, err);
  }
}

/** `{ before, after }` holding only the keys whose value changed (null when nothing did). */
export function changedFields<T extends Record<string, unknown>>(before: T, after: Partial<T>) {
  const keys = Object.keys(after).filter(
    (key) => after[key] !== undefined && JSON.stringify(before[key]) !== JSON.stringify(after[key])
  );
  if (!keys.length) return null;
  return {
    before: Object.fromEntries(keys.map((key) => [key, before[key] ?? null])),
    after: Object.fromEntries(keys.map((key) => [key, after[key] ?? null])),
  };
}

export interface AuditLogFilters {
  actorId?: number;
  /** Exact action, or a prefix ending in "." (e.g. "invoice."). */
  action?: string;
  entityType?: string;
  entityId?: string;
  from?: Date;
  /** Exclusive upper bound. */
  to?: Date;
  search?: string;
}

export function auditLogWhere(filters: AuditLogFilters): Prisma.AuditLogWhereInput {
  return {
    AND: [
      filters.actorId ? { actorId: filters.actorId } : {},
      filters.action
        ? filters.action.endsWith(".")
          ? { action: { startsWith: filters.action } }
          : { action: filters.action }
        : {},
      filters.entityType ? { entityType: filters.entityType } : {},
      filters.entityId ? { entityId: filters.entityId } : {},
      filters.from || filters.to ? { at: { gte: filters.from, lt: filters.to } } : {},
      filters.search
        ? {
            OR: [
              { summary: { contains: filters.search, mode: "insensitive" } },
              { actorEmail: { contains: filters.search, mode: "insensitive" } },
            ],
          }
        : {},
    ],
  };
}

export const auditLogSelect = {
  id: true,
  at: true,
  actor: { select: userRefSelect },
  actorEmail: true,
  action: true,
  entityType: true,
  entityId: true,
  summary: true,
  meta: true,
  ip: true,
} satisfies Prisma.AuditLogSelect;

/** Newest first. */
export async function listAuditLogs(params: AuditLogFilters & { page: number; perPage: number }) {
  const where = auditLogWhere(params);
  const [total, logs] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      select: auditLogSelect,
      orderBy: [{ at: "desc" }, { id: "desc" }],
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);
  return { logs, meta: pageMeta(params.page, params.perPage, total) };
}

/** Distinct actions with how often each was recorded, for the filter dropdown. */
export async function listAuditActions() {
  const rows = await prisma.auditLog.groupBy({ by: ["action"], _count: { _all: true }, orderBy: { action: "asc" } });
  return rows.map((row) => ({ action: row.action, count: row._count._all }));
}

/** `crm.deleted_permanent` for a company, contact, lead, deal or task. */
export function auditCrmPermanentDelete(db: Db, type: "company" | "contact" | "lead" | "deal" | "task", id: number, name: string) {
  return audit(db, undefined, {
    action: "crm.deleted_permanent",
    entityType: type,
    entityId: id,
    summary: `Permanently deleted ${type} ${name}`,
    meta: { type, id, name },
  });
}
