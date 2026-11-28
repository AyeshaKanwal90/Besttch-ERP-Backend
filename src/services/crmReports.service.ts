import { LeadSource, LeadStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { can, CrmActor, dealScope, leadScope, taskScope } from "./crmAccess";
import { OPEN_STAGES, sumMoney } from "./crmFormat";
import { PIPELINE } from "./crmDeals.service";
import { dueFilter } from "./crmTasks.service";

const ratio = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 10000) / 10000);

/**
 * CRM summary. crm.reports.view covers every lead and deal;
 * crm.reports.view.team only those assigned to the caller. `from` / `to`
 * filter on the lead's and the deal's createdAt (`to` is exclusive).
 */
export async function getSummary(actor: CrmActor, params: { from?: Date; to?: Date }) {
  const all = can(actor, "crm.reports.view");
  const mine = all ? {} : { assignedToId: actor.id };
  const created = params.from || params.to ? { createdAt: { gte: params.from, lt: params.to } } : {};

  const leadWhere: Prisma.LeadWhereInput = { deletedAt: null, ...mine, ...created };
  const dealWhere: Prisma.DealWhereInput = { deletedAt: null, ...mine, ...created };

  const [bySource, byStatus, total, converted, byStage] = await Promise.all([
    prisma.lead.groupBy({ by: ["source"], where: leadWhere, _count: { _all: true } }),
    prisma.lead.groupBy({ by: ["status"], where: leadWhere, _count: { _all: true } }),
    prisma.lead.count({ where: leadWhere }),
    prisma.lead.count({ where: { ...leadWhere, convertedAt: { not: null } } }),
    prisma.deal.groupBy({ by: ["stage"], where: dealWhere, _count: { _all: true }, _sum: { value: true } }),
  ]);

  const stages = PIPELINE.map((stage) => {
    const row = byStage.find((r) => r.stage === stage);
    return { stage, count: row?._count._all ?? 0, value: sumMoney([row?._sum.value]) };
  });
  const open = stages.filter((s) => (OPEN_STAGES as readonly string[]).includes(s.stage));
  const won = stages.find((s) => s.stage === "won")!;
  const lost = stages.find((s) => s.stage === "lost")!;

  return {
    leadsBySource: Object.values(LeadSource).map((source) => ({
      source,
      count: bySource.find((r) => r.source === source)?._count._all ?? 0,
    })),
    leadsByStatus: Object.values(LeadStatus).map((status) => ({
      status,
      count: byStatus.find((r) => r.status === status)?._count._all ?? 0,
    })),
    conversion: { total, converted, rate: ratio(converted, total) },
    pipeline: {
      openValue: sumMoney(open.map((s) => s.value)),
      openCount: open.reduce((sum, s) => sum + s.count, 0),
      byStage: stages,
    },
    wonLost: {
      won: won.count,
      lost: lost.count,
      wonValue: won.value,
      lostValue: lost.value,
      winRate: ratio(won.count, won.count + lost.count),
    },
    scope: all ? ("all" as const) : ("mine" as const),
  };
}

const CRM_VIEW_PERMISSIONS = [
  "crm.contacts.view",
  "crm.contacts.view.assigned",
  "crm.leads.view",
  "crm.leads.view.assigned",
  "crm.deals.view",
  "crm.deals.view.assigned",
  "crm.tasks.view",
  "crm.tasks.view.assigned",
] as const;

/** The dashboard's CRM block, scoped like the lists; null without any CRM view permission. */
export async function getDashboardStats(actor: CrmActor) {
  if (!can(actor, ...CRM_VIEW_PERMISSIONS)) return null;

  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const [openLeads, newLeadsThisWeek, openDeals, tasksDueToday, overdueTasks] = await Promise.all([
    prisma.lead.count({
      where: { AND: [leadScope(actor), { status: { in: [...OPEN_STAGES] }, convertedAt: null }] },
    }),
    prisma.lead.count({ where: { AND: [leadScope(actor), { createdAt: { gte: weekAgo } }] } }),
    prisma.deal.aggregate({
      where: { AND: [dealScope(actor), { stage: { in: [...OPEN_STAGES] } }] },
      _sum: { value: true },
    }),
    prisma.task.count({ where: { AND: [taskScope(actor), { status: "open" }, dueFilter("today", now)] } }),
    prisma.task.count({ where: { AND: [taskScope(actor), dueFilter("overdue", now)] } }),
  ]);

  return {
    openLeads,
    newLeadsThisWeek,
    openDealValue: sumMoney([openDeals._sum.value]),
    tasksDueToday,
    overdueTasks,
  };
}
