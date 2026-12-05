import { DealStage, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { auditCrmPermanentDelete } from "./audit.service";
import { assertAssignableUser, can, CrmActor, dealScope, notFound, pageMeta } from "./crmAccess";
import { CLOSED_STAGES, dealSelect, formatDeal, sumMoney } from "./crmFormat";
import { logStatusChange } from "./crmActivities.service";

type Tx = Prisma.TransactionClient;

export const PIPELINE: DealStage[] = ["new", "contacted", "qualified", "won", "lost"];

export interface DealInput {
  title: string;
  value?: number;
  stage?: DealStage;
  expectedCloseDate?: Date | null;
  companyId?: number | null;
  contactId?: number | null;
  leadId?: number | null;
  assignedToId?: number | null;
  notes?: string | null;
  lostReason?: string | null;
}

export interface ListDealsParams {
  search?: string;
  stage?: DealStage;
  assignedToId?: number;
  companyId?: number;
  contactId?: number;
  archived: boolean;
  sort: "createdAt" | "value" | "expectedCloseDate";
  direction?: "asc" | "desc";
  page: number;
  perPage: number;
}

const isClosed = (stage: DealStage) => (CLOSED_STAGES as readonly string[]).includes(stage);

function searchFilter(search?: string): Prisma.DealWhereInput {
  if (!search) return {};
  return {
    OR: [
      { title: { contains: search, mode: "insensitive" } },
      { company: { name: { contains: search, mode: "insensitive" } } },
    ],
  };
}

export async function listDeals(actor: CrmActor, params: ListDealsParams) {
  const where: Prisma.DealWhereInput = {
    AND: [
      dealScope(actor, { archived: params.archived }),
      searchFilter(params.search),
      params.stage ? { stage: params.stage } : {},
      params.assignedToId ? { assignedToId: params.assignedToId } : {},
      params.companyId ? { companyId: params.companyId } : {},
      params.contactId ? { contactId: params.contactId } : {},
    ],
  };

  const direction = params.direction ?? "desc";
  const orderBy: Prisma.DealOrderByWithRelationInput[] =
    params.sort === "expectedCloseDate"
      ? [{ expectedCloseDate: { sort: direction, nulls: "last" } }, { id: direction }]
      : [{ [params.sort]: direction }, { id: direction }];

  const [total, rows] = await Promise.all([
    prisma.deal.count({ where }),
    prisma.deal.findMany({
      where,
      select: dealSelect,
      orderBy,
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);

  return { deals: rows.map(formatDeal), meta: pageMeta(params.page, params.perPage, total) };
}

/** Every pipeline column, in order, with its deals sorted by position. */
export async function getBoard(actor: CrmActor, params: { search?: string; assignedToId?: number }) {
  const rows = await prisma.deal.findMany({
    where: {
      AND: [dealScope(actor), searchFilter(params.search), params.assignedToId ? { assignedToId: params.assignedToId } : {}],
    },
    select: dealSelect,
    orderBy: [{ position: "asc" }, { id: "asc" }],
  });
  const deals = rows.map(formatDeal);

  return {
    stages: PIPELINE.map((stage) => {
      const column = deals.filter((deal) => deal.stage === stage);
      return {
        stage,
        deals: column,
        count: column.length,
        totalValue: sumMoney(column.map((deal) => deal.value)),
      };
    }),
  };
}

export async function findVisibleDeal(actor: CrmActor, id: number) {
  const deal = await prisma.deal.findFirst({ where: { AND: [{ id }, dealScope(actor)] }, select: dealSelect });
  if (!deal) notFound("Deal");
  return deal;
}

export async function getDeal(actor: CrmActor, id: number) {
  return formatDeal(await findVisibleDeal(actor, id));
}

async function assertLinksExist(input: Partial<DealInput>) {
  const errors: Record<string, string[]> = {};
  const [company, contact, lead] = await Promise.all([
    input.companyId ? prisma.company.findFirst({ where: { id: input.companyId, deletedAt: null }, select: { id: true } }) : true,
    input.contactId ? prisma.contact.findFirst({ where: { id: input.contactId, deletedAt: null }, select: { id: true } }) : true,
    input.leadId ? prisma.lead.findFirst({ where: { id: input.leadId, deletedAt: null }, select: { id: true } }) : true,
  ]);
  if (!company) errors.companyId = ["Company does not exist"];
  if (!contact) errors.contactId = ["Contact does not exist"];
  if (!lead) errors.leadId = ["Lead does not exist"];
  if (Object.keys(errors).length) throw ApiError.unprocessable("Validation failed", errors);

  await assertAssignableUser(input.assignedToId, "assignedToId");
}

function lostReasonRequired(): never {
  throw ApiError.unprocessable("Validation failed", { lostReason: ["Say why the deal was lost"] });
}

/** Makes room at the top (position 0) of a pipeline column. */
export async function makeRoomAtTop(tx: Tx, stage: DealStage) {
  await tx.deal.updateMany({ where: { stage, deletedAt: null }, data: { position: { increment: 1 } } });
}

/** Rewrites positions 0..n-1 in the given order, touching only rows that change. */
async function renumber(tx: Tx, column: { id: number; position: number }[]) {
  for (const [index, deal] of column.entries()) {
    if (deal.position !== index) {
      await tx.deal.update({ where: { id: deal.id }, data: { position: index } });
    }
  }
}

async function columnDeals(tx: Tx, stage: DealStage, excludeId: number) {
  return tx.deal.findMany({
    where: { stage, deletedAt: null, id: { not: excludeId } },
    select: { id: true, position: true },
    orderBy: [{ position: "asc" }, { id: "asc" }],
  });
}

/** New deals go on top of their column. */
export async function createDeal(input: DealInput) {
  const stage = input.stage ?? "new";
  if (stage === "lost" && !input.lostReason) lostReasonRequired();
  await assertLinksExist(input);

  const deal = await prisma.$transaction(async (tx) => {
    await makeRoomAtTop(tx, stage);
    return tx.deal.create({
      data: {
        ...input,
        stage,
        position: 0,
        lostReason: stage === "lost" ? input.lostReason : null,
        closedAt: isClosed(stage) ? new Date() : null,
      },
      select: dealSelect,
    });
  });
  return formatDeal(deal);
}

export async function updateDeal(actor: CrmActor, id: number, input: Partial<Omit<DealInput, "stage">>) {
  const existing = await findVisibleDeal(actor, id);
  await assertLinksExist(input);

  // A lost reason only belongs on a lost deal.
  const lostReason = existing.stage === "lost" ? input.lostReason : undefined;
  if (existing.stage === "lost" && lostReason === null) lostReasonRequired();

  const deal = await prisma.deal.update({
    where: { id },
    data: { ...input, lostReason },
    select: dealSelect,
  });
  return formatDeal(deal);
}

/**
 * Moves a deal to `position` in the `stage` column (or reorders it in its
 * own column) and renumbers both columns. Entering won/lost sets
 * closedAt; leaving them clears closedAt and lostReason. A stage change
 * writes a status_change activity.
 */
export async function moveDeal(
  actor: CrmActor,
  id: number,
  input: { stage: DealStage; position: number; lostReason?: string | null }
) {
  const existing = await findVisibleDeal(actor, id);
  if (!can(actor, "crm.deals.manage") && !(can(actor, "crm.deals.move.assigned") && existing.assignedToId === actor.id)) {
    throw ApiError.forbidden("You do not have permission to move this deal");
  }

  const from = existing.stage;
  const to = input.stage;
  const stageChanged = from !== to;

  let lostReason: string | null = null;
  if (to === "lost") {
    lostReason = input.lostReason || (from === "lost" ? existing.lostReason : null);
    if (!lostReason) lostReasonRequired();
  }

  const closedAt = !isClosed(to) ? null : stageChanged ? new Date() : existing.closedAt;

  await prisma.$transaction(async (tx) => {
    const target = await columnDeals(tx, to, id);
    const position = Math.min(input.position, target.length);

    await tx.deal.update({ where: { id }, data: { stage: to, position, closedAt, lostReason } });

    const ordered = [...target];
    ordered.splice(position, 0, { id, position });
    await renumber(tx, ordered);

    if (stageChanged) {
      await renumber(tx, await columnDeals(tx, from, id));
      await logStatusChange(tx, { dealId: id }, { from, to, userId: actor.id });
    }
  });

  return getDeal(actor, id);
}

/** Archives the deal (or deletes it for good) and closes the gap in its column. */
export async function deleteDeal(actor: CrmActor, id: number, options: { permanent: boolean }) {
  const deal = await prisma.deal.findFirst({
    where: { AND: [{ id }, dealScope(actor, { includeArchived: options.permanent })] },
    select: { id: true, stage: true, title: true },
  });
  if (!deal) notFound("Deal");

  await prisma.$transaction(async (tx) => {
    if (options.permanent) {
      await tx.deal.delete({ where: { id } });
      await auditCrmPermanentDelete(tx, "deal", id, deal.title);
    } else {
      await tx.deal.update({ where: { id }, data: { deletedAt: new Date() } });
    }
    await renumber(tx, await columnDeals(tx, deal.stage, id));
  });
}

/** Restored deals go back on top of their column. */
export async function restoreDeal(actor: CrmActor, id: number) {
  const archived = await prisma.deal.findFirst({
    where: { AND: [{ id }, dealScope(actor, { archived: true })] },
    select: { id: true, stage: true },
  });
  if (!archived) notFound("Deal");

  const deal = await prisma.$transaction(async (tx) => {
    await makeRoomAtTop(tx, archived.stage);
    return tx.deal.update({ where: { id }, data: { deletedAt: null, position: 0 }, select: dealSelect });
  });
  return formatDeal(deal);
}
