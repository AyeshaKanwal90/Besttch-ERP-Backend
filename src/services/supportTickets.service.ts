import { Prisma, SupportTicketStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { pageMeta } from "./crmAccess";
import { formatTicket, formatTicketDetail, ticketDetailSelect, ticketSelect, TicketView } from "./supportFormat";
import { notifyTicketCreator } from "./supportNotify";

/**
 * The internal support inbox (support.view / support.reply).
 *
 * Status rules: a client creates a request as open; a staff reply sets it
 * to answered, a client reply back to open. Closed requests take no
 * replies until reopened (internal only). Status changes claim the row
 * with a conditional update, so concurrent replies can't undo a close.
 */

export interface ListTicketsParams {
  status?: SupportTicketStatus;
  companyId?: number;
  search?: string;
  from?: Date;
  /** Exclusive upper bound. */
  to?: Date;
  sort: "lastMessageAt" | "createdAt";
  direction?: "asc" | "desc";
  page: number;
  perPage: number;
}

export function ticketNotFound(): never {
  throw ApiError.notFound("Request not found");
}

/** One ticket with its messages, in the given view; 404 when `where` matches nothing. */
export async function findTicketDetail(where: Prisma.SupportTicketWhereInput, view: TicketView) {
  const row = await prisma.supportTicket.findFirst({ where, select: ticketDetailSelect });
  if (!row) ticketNotFound();
  return formatTicketDetail(row, view);
}

/** Paginated tickets matching `where`, in the given view. */
export async function pageTickets(
  where: Prisma.SupportTicketWhereInput,
  options: { orderBy: Prisma.SupportTicketOrderByWithRelationInput[]; page: number; perPage: number; view: TicketView }
) {
  const [total, rows] = await Promise.all([
    prisma.supportTicket.count({ where }),
    prisma.supportTicket.findMany({
      where,
      select: ticketSelect,
      orderBy: options.orderBy,
      skip: (options.page - 1) * options.perPage,
      take: options.perPage,
    }),
  ]);
  return { tickets: rows.map((row) => formatTicket(row, options.view)), meta: pageMeta(options.page, options.perPage, total) };
}

export async function listTickets(params: ListTicketsParams) {
  const contains = params.search ? { contains: params.search, mode: "insensitive" as const } : undefined;
  const where: Prisma.SupportTicketWhereInput = {
    AND: [
      params.status ? { status: params.status } : {},
      params.companyId ? { companyId: params.companyId } : {},
      contains ? { OR: [{ ticketNumber: contains }, { subject: contains }, { company: { name: contains } }] } : {},
      params.from || params.to ? { createdAt: { gte: params.from, lt: params.to } } : {},
    ],
  };
  const direction = params.direction ?? "desc";
  return pageTickets(where, {
    orderBy: [{ [params.sort]: direction }, { id: direction }],
    page: params.page,
    perPage: params.perPage,
    view: "internal",
  });
}

export async function getTicket(id: number) {
  return findTicketDetail({ id }, "internal");
}

/** Staff reply: the ticket becomes answered and the client is emailed. */
export async function replyAsStaff(id: number, authorId: number, body: string) {
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.supportTicket.updateMany({
      where: { id, status: { not: "closed" } },
      data: { status: "answered", lastMessageAt: now },
    });
    if (claimed.count !== 1) {
      const exists = await tx.supportTicket.findUnique({ where: { id }, select: { id: true } });
      if (!exists) ticketNotFound();
      throw ApiError.unprocessable("Reopen the request first");
    }
    await tx.supportMessage.create({ data: { ticketId: id, body, authorId, createdAt: now } });
  });

  const ticket = await getTicket(id);
  const author = ticket.messages[ticket.messages.length - 1]?.author;
  await notifyTicketCreator(ticket, { body, authorName: author?.name ?? "BestTech" });
  return ticket;
}

/** Closes the request. Closing a closed request changes nothing. */
export async function closeTicket(id: number, userId: number) {
  await prisma.supportTicket.updateMany({
    where: { id, status: { not: "closed" } },
    data: { status: "closed", closedAt: new Date(), closedById: userId },
  });
  return getTicket(id);
}

/** Reopens a closed request as open. Reopening an open one changes nothing. */
export async function reopenTicket(id: number) {
  await prisma.supportTicket.updateMany({
    where: { id, status: "closed" },
    data: { status: "open", closedAt: null, closedById: null },
  });
  return getTicket(id);
}

/** Dashboard counts: requests waiting on staff (open) and on the client (answered). */
export async function getSupportStats(permissions: Set<string>) {
  if (!permissions.has("support.view")) return null;
  const [open, answered] = await Promise.all([
    prisma.supportTicket.count({ where: { status: "open" } }),
    prisma.supportTicket.count({ where: { status: "answered" } }),
  ]);
  return { open, answered };
}
