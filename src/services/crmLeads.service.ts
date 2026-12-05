import { LeadSource, LeadStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { auditCrmPermanentDelete } from "./audit.service";
import { assertAssignableUser, can, CrmActor, leadScope, notFound, pageMeta } from "./crmAccess";
import { formatLead, leadSelect } from "./crmFormat";
import { logStatusChange } from "./crmActivities.service";

export interface LeadInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  companyName?: string | null;
  service?: string | null;
  message?: string | null;
  source?: LeadSource;
  status?: LeadStatus;
  assignedToId?: number | null;
  notes?: string | null;
  lostReason?: string | null;
}

export interface ListLeadsParams {
  search?: string;
  status?: LeadStatus;
  source?: LeadSource;
  assignedToId?: number | "unassigned";
  from?: Date;
  /** Exclusive upper bound. */
  to?: Date;
  converted?: boolean;
  archived: boolean;
  sort: "createdAt" | "name" | "status";
  direction?: "asc" | "desc";
  page: number;
  perPage: number;
}

/** Fields crm.leads.manage.assigned may change on the user's own leads. */
const ASSIGNED_EDITABLE = new Set(["status", "notes", "lostReason"]);

export async function listLeads(actor: CrmActor, params: ListLeadsParams) {
  const search = params.search;
  const where: Prisma.LeadWhereInput = {
    AND: [
      leadScope(actor, { archived: params.archived }),
      search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
              { companyName: { contains: search, mode: "insensitive" } },
            ],
          }
        : {},
      params.status ? { status: params.status } : {},
      params.source ? { source: params.source } : {},
      params.assignedToId !== undefined
        ? { assignedToId: params.assignedToId === "unassigned" ? null : params.assignedToId }
        : {},
      params.from || params.to ? { createdAt: { gte: params.from, lt: params.to } } : {},
      params.converted === undefined ? {} : { convertedAt: params.converted ? { not: null } : null },
    ],
  };

  const direction = params.direction ?? (params.sort === "createdAt" ? "desc" : "asc");

  const [total, rows] = await Promise.all([
    prisma.lead.count({ where }),
    prisma.lead.findMany({
      where,
      select: leadSelect,
      orderBy: [{ [params.sort]: direction }, { id: direction }],
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);

  return { leads: rows.map(formatLead), meta: pageMeta(params.page, params.perPage, total) };
}

export async function findVisibleLead(actor: CrmActor, id: number) {
  const lead = await prisma.lead.findFirst({ where: { AND: [{ id }, leadScope(actor)] }, select: leadSelect });
  if (!lead) notFound("Lead");
  return lead;
}

/**
 * crm.leads.manage changes any lead; crm.leads.manage.assigned only the
 * leads assigned to the user. Call after the lead was found in scope.
 */
export function assertCanChangeLead(actor: CrmActor, lead: { assignedToId: number | null }) {
  if (can(actor, "crm.leads.manage")) return;
  if (can(actor, "crm.leads.manage.assigned") && lead.assignedToId === actor.id) return;
  throw ApiError.forbidden("You do not have permission to change this lead");
}

export async function getLead(actor: CrmActor, id: number) {
  return formatLead(await findVisibleLead(actor, id));
}

function assertLostReason(status: LeadStatus | undefined, lostReason: string | null | undefined) {
  if (status === "lost" && !lostReason) {
    throw ApiError.unprocessable("Validation failed", { lostReason: ["Say why the lead was lost"] });
  }
}

export async function createLead(input: LeadInput) {
  assertLostReason(input.status, input.lostReason);
  await assertAssignableUser(input.assignedToId, "assignedToId");

  const lead = await prisma.lead.create({
    data: { ...input, lostReason: input.status === "lost" ? input.lostReason : null },
    select: leadSelect,
  });
  return formatLead(lead);
}

/** Leads from the public website form. */
export async function createPublicLead(input: {
  name: string;
  email: string;
  phone?: string | null;
  companyName?: string | null;
  service?: string | null;
  message?: string | null;
}) {
  const lead = await prisma.lead.create({
    data: { ...input, source: "website", status: "new" },
    select: { id: true },
  });
  return lead;
}

export async function updateLead(actor: CrmActor, id: number, input: Partial<LeadInput>) {
  const existing = await findVisibleLead(actor, id);
  assertCanChangeLead(actor, existing);

  if (!can(actor, "crm.leads.manage")) {
    const fields = Object.keys(input).filter((key) => input[key as keyof LeadInput] !== undefined);
    if (fields.some((field) => !ASSIGNED_EDITABLE.has(field))) {
      throw ApiError.forbidden("You can only change the status, notes and lost reason of your leads");
    }
  }

  const status = input.status ?? existing.status;
  const lostReason = status === "lost" ? (input.lostReason !== undefined ? input.lostReason : existing.lostReason) : null;
  assertLostReason(status, lostReason);
  await assertAssignableUser(input.assignedToId, "assignedToId");

  const lead = await prisma.$transaction(async (tx) => {
    const updated = await tx.lead.update({
      where: { id },
      data: { ...input, lostReason },
      select: leadSelect,
    });
    if (status !== existing.status) {
      await logStatusChange(tx, { leadId: id }, { from: existing.status, to: status, userId: actor.id });
    }
    return updated;
  });

  return formatLead(lead);
}

export async function deleteLead(actor: CrmActor, id: number, options: { permanent: boolean }) {
  const lead = await prisma.lead.findFirst({
    where: { AND: [{ id }, leadScope(actor, { includeArchived: options.permanent })] },
    select: { id: true, name: true },
  });
  if (!lead) notFound("Lead");

  if (options.permanent) {
    await prisma.lead.delete({ where: { id } });
    await auditCrmPermanentDelete(prisma, "lead", id, lead.name);
  } else {
    await prisma.lead.update({ where: { id }, data: { deletedAt: new Date() } });
  }
}

export async function restoreLead(actor: CrmActor, id: number) {
  const archived = await prisma.lead.findFirst({
    where: { AND: [{ id }, leadScope(actor, { archived: true })] },
    select: { id: true },
  });
  if (!archived) notFound("Lead");

  const lead = await prisma.lead.update({ where: { id }, data: { deletedAt: null }, select: leadSelect });
  return formatLead(lead);
}
