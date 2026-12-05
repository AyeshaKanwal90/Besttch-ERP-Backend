import { Prisma, TaskPriority, TaskStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { auditCrmPermanentDelete } from "./audit.service";
import { assertAssignableUser, can, CrmActor, notFound, pageMeta, taskScope } from "./crmAccess";
import { formatTask, taskSelect } from "./crmFormat";
import { assertRecordVisible, RecordLink } from "./crmActivities.service";

export interface CreateTaskInput extends RecordLink {
  title: string;
  description?: string | null;
  dueAt?: Date | null;
  priority?: TaskPriority;
  assignedToId?: number;
}

export interface UpdateTaskInput {
  title?: string;
  description?: string | null;
  dueAt?: Date | null;
  priority?: TaskPriority;
  status?: TaskStatus;
  assignedToId?: number;
}

export interface ListTasksParams {
  status?: TaskStatus;
  due?: "overdue" | "today" | "week";
  assignedToId?: number;
  contactId?: number;
  companyId?: number;
  leadId?: number;
  dealId?: number;
  archived: boolean;
  sort: "dueAt" | "createdAt" | "priority";
  direction?: "asc" | "desc";
  page: number;
  perPage: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function startOfDay(date = new Date()) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  return start;
}

/** Due-date windows, in the server's time zone. */
export function dueFilter(due: "overdue" | "today" | "week", now = new Date()): Prisma.TaskWhereInput {
  const today = startOfDay(now);
  if (due === "overdue") return { status: "open", dueAt: { lt: now } };
  if (due === "today") return { dueAt: { gte: today, lt: new Date(today.getTime() + DAY_MS) } };
  return { dueAt: { gte: today, lt: new Date(today.getTime() + 7 * DAY_MS) } };
}

export async function listTasks(actor: CrmActor, params: ListTasksParams) {
  const now = new Date();
  const where: Prisma.TaskWhereInput = {
    AND: [
      taskScope(actor, { archived: params.archived }),
      params.status ? { status: params.status } : {},
      params.due ? dueFilter(params.due, now) : {},
      params.assignedToId ? { assignedToId: params.assignedToId } : {},
      params.contactId ? { contactId: params.contactId } : {},
      params.companyId ? { companyId: params.companyId } : {},
      params.leadId ? { leadId: params.leadId } : {},
      params.dealId ? { dealId: params.dealId } : {},
    ],
  };

  // Soonest first by default; for priority, high first.
  const direction = params.direction ?? (params.sort === "dueAt" ? "asc" : "desc");
  const orderBy: Prisma.TaskOrderByWithRelationInput[] =
    params.sort === "dueAt"
      ? [{ dueAt: { sort: direction, nulls: "last" } }, { id: "asc" }]
      : params.sort === "priority"
        ? [{ priority: direction }, { dueAt: { sort: "asc", nulls: "last" } }, { id: "asc" }]
        : [{ createdAt: direction }, { id: direction }];

  const [total, rows] = await Promise.all([
    prisma.task.count({ where }),
    prisma.task.findMany({
      where,
      select: taskSelect,
      orderBy,
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);

  return { tasks: rows.map((row) => formatTask(row, now)), meta: pageMeta(params.page, params.perPage, total) };
}

async function findVisibleTask(actor: CrmActor, id: number) {
  const task = await prisma.task.findFirst({ where: { AND: [{ id }, taskScope(actor)] }, select: taskSelect });
  if (!task) notFound("Task");
  return task;
}

/**
 * crm.tasks.manage assigns tasks to anyone (default: the caller).
 * crm.tasks.manage.assigned only creates tasks for the caller, on records
 * the caller can see.
 */
export async function createTask(actor: CrmActor, input: CreateTaskInput) {
  const { assignedToId, ...data } = input;

  if (!can(actor, "crm.tasks.manage") && assignedToId !== undefined && assignedToId !== actor.id) {
    throw ApiError.forbidden("You can only create tasks for yourself");
  }
  if (assignedToId !== undefined && assignedToId !== actor.id) {
    await assertAssignableUser(assignedToId, "assignedToId");
  }
  await assertRecordVisible(actor, data);

  const task = await prisma.task.create({
    data: { ...data, assignedToId: assignedToId ?? actor.id, createdById: actor.id },
    select: taskSelect,
  });
  return formatTask(task);
}

/**
 * crm.tasks.manage edits any task. crm.tasks.manage.assigned edits the
 * caller's own tasks and can't hand them to someone else.
 */
export async function updateTask(actor: CrmActor, id: number, input: UpdateTaskInput) {
  const existing = await findVisibleTask(actor, id);
  const reassigning = input.assignedToId !== undefined && input.assignedToId !== existing.assignedToId;

  if (!can(actor, "crm.tasks.manage")) {
    if (!can(actor, "crm.tasks.manage.assigned") || existing.assignedToId !== actor.id) {
      throw ApiError.forbidden("You can only change your own tasks");
    }
    if (reassigning) throw ApiError.forbidden("You can't reassign tasks");
  }
  if (reassigning) await assertAssignableUser(input.assignedToId, "assignedToId");

  const completedAt =
    input.status === undefined || input.status === existing.status
      ? undefined
      : input.status === "done"
        ? new Date()
        : null;

  const task = await prisma.task.update({
    where: { id },
    data: { ...input, completedAt },
    select: taskSelect,
  });
  return formatTask(task);
}

export async function deleteTask(actor: CrmActor, id: number, options: { permanent: boolean }) {
  const task = await prisma.task.findFirst({
    where: { AND: [{ id }, taskScope(actor, { includeArchived: options.permanent })] },
    select: { id: true, title: true },
  });
  if (!task) notFound("Task");

  if (options.permanent) {
    await prisma.task.delete({ where: { id } });
    await auditCrmPermanentDelete(prisma, "task", id, task.title);
  } else {
    await prisma.task.update({ where: { id }, data: { deletedAt: new Date() } });
  }
}

export async function restoreTask(actor: CrmActor, id: number) {
  const archived = await prisma.task.findFirst({
    where: { AND: [{ id }, taskScope(actor, { archived: true })] },
    select: { id: true },
  });
  if (!archived) notFound("Task");

  const task = await prisma.task.update({ where: { id }, data: { deletedAt: null }, select: taskSelect });
  return formatTask(task);
}
