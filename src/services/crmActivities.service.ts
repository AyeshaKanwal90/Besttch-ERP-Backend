import { ActivityType, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { companyScope, contactScope, CrmActor, dealScope, leadScope, notFound, pageMeta } from "./crmAccess";
import { activitySelect, formatActivity } from "./crmFormat";

type Tx = Prisma.TransactionClient;

export type ActivityLink = { leadId: number } | { dealId: number };

export interface RecordLink {
  contactId?: number | null;
  companyId?: number | null;
  leadId?: number | null;
  dealId?: number | null;
}

/** System entry written when a lead's status or a deal's stage changes. */
export async function logStatusChange(
  tx: Tx,
  link: ActivityLink,
  change: { from: string; to: string; userId: number | null }
) {
  const what = "leadId" in link ? "Status" : "Stage";
  await tx.activity.create({
    data: {
      ...link,
      type: "status_change",
      body: `${what} changed from ${change.from} to ${change.to}`,
      userId: change.userId,
      meta: { from: change.from, to: change.to },
    },
  });
}

/** 404s unless the linked record exists, is live and is visible to the caller. */
export async function assertRecordVisible(actor: CrmActor, link: RecordLink) {
  if (link.contactId) {
    const found = await prisma.contact.findFirst({ where: { AND: [{ id: link.contactId }, contactScope(actor)] }, select: { id: true } });
    if (!found) notFound("Contact");
  }
  if (link.companyId) {
    const found = await prisma.company.findFirst({ where: { AND: [{ id: link.companyId }, companyScope(actor)] }, select: { id: true } });
    if (!found) notFound("Company");
  }
  if (link.leadId) {
    const found = await prisma.lead.findFirst({ where: { AND: [{ id: link.leadId }, leadScope(actor)] }, select: { id: true } });
    if (!found) notFound("Lead");
  }
  if (link.dealId) {
    const found = await prisma.deal.findFirst({ where: { AND: [{ id: link.dealId }, dealScope(actor)] }, select: { id: true } });
    if (!found) notFound("Deal");
  }
}

/**
 * Which activities make up a record's timeline:
 *   contact  its own, its deals', and the lead it was converted from
 *   company  its own, its contacts' and its deals'
 *   lead / deal  their own
 */
function timelineFilter(link: RecordLink): Prisma.ActivityWhereInput {
  if (link.contactId) {
    const id = link.contactId;
    return {
      OR: [
        { contactId: id },
        { deal: { contactId: id, deletedAt: null } },
        { lead: { convertedContactId: id, deletedAt: null } },
      ],
    };
  }
  if (link.companyId) {
    const id = link.companyId;
    return {
      OR: [
        { companyId: id },
        { contact: { companyId: id, deletedAt: null } },
        { deal: { companyId: id, deletedAt: null } },
      ],
    };
  }
  if (link.leadId) return { leadId: link.leadId };
  return { dealId: link.dealId };
}

/** Activities on any record the caller can see. */
function feedFilter(actor: CrmActor): Prisma.ActivityWhereInput {
  return {
    OR: [
      { contactId: { not: null }, contact: contactScope(actor) },
      { companyId: { not: null }, company: companyScope(actor) },
      { leadId: { not: null }, lead: leadScope(actor) },
      { dealId: { not: null }, deal: dealScope(actor) },
    ],
  };
}

export async function listActivities(
  actor: CrmActor,
  params: RecordLink & { type?: ActivityType; page: number; perPage: number }
) {
  const { type, page, perPage, ...link } = params;
  const hasRecord = Boolean(link.contactId || link.companyId || link.leadId || link.dealId);
  if (hasRecord) await assertRecordVisible(actor, link);

  const where: Prisma.ActivityWhereInput = {
    AND: [hasRecord ? timelineFilter(link) : feedFilter(actor), type ? { type } : {}],
  };

  const [total, rows] = await Promise.all([
    prisma.activity.count({ where }),
    prisma.activity.findMany({
      where,
      select: activitySelect,
      orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * perPage,
      take: perPage,
    }),
  ]);

  return { activities: rows.map(formatActivity), meta: pageMeta(page, perPage, total) };
}

export async function createActivity(
  actor: CrmActor,
  input: RecordLink & { type: Exclude<ActivityType, "status_change">; body: string; occurredAt?: Date }
) {
  const { type, body, occurredAt, ...link } = input;
  if ([link.contactId, link.companyId, link.leadId, link.dealId].filter(Boolean).length !== 1) {
    throw ApiError.unprocessable("Validation failed", { link: ["Attach the activity to exactly one record"] });
  }
  await assertRecordVisible(actor, link);

  const activity = await prisma.activity.create({
    data: { type, body, occurredAt, userId: actor.id, ...link },
    select: activitySelect,
  });
  return formatActivity(activity);
}
