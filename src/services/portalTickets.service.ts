import { Prisma, SupportTicketStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { nextNumber } from "./numbering.service";
import { formatTicket, ticketSelect } from "./supportFormat";
import { notifySupportInbox } from "./supportNotify";
import { findTicketDetail, pageTickets, ticketNotFound } from "./supportTickets.service";

/**
 * Support requests in the client portal. Every function takes the
 * caller's companyId first: a client sees every request of their company
 * (all of its contacts) and nothing else. Clients can't close requests.
 */

export const CLOSED_REQUEST_MESSAGE = "This request is closed. Please open a new one.";

export function portalTicketScope(companyId: number): Prisma.SupportTicketWhereInput {
  return { companyId };
}

const NEWEST_FIRST: Prisma.SupportTicketOrderByWithRelationInput[] = [{ lastMessageAt: "desc" }, { id: "desc" }];

export async function listPortalTickets(companyId: number, params: { status?: SupportTicketStatus; page: number; perPage: number }) {
  return pageTickets(
    { AND: [portalTicketScope(companyId), params.status ? { status: params.status } : {}] },
    { orderBy: NEWEST_FIRST, page: params.page, perPage: params.perPage, view: "portal" }
  );
}

export async function getPortalTicket(companyId: number, id: number) {
  return findTicketDetail({ AND: [portalTicketScope(companyId), { id }] }, "portal");
}

/** Opens a request (status open) with its first message and emails the support inbox. */
export async function createPortalTicket(
  companyId: number,
  author: { userId: number; contactId: number },
  input: { subject: string; message: string }
) {
  const now = new Date();
  const ticket = await prisma.$transaction(async (tx) => {
    const ticketNumber = await nextNumber(tx, "REQ", now.getFullYear());
    return tx.supportTicket.create({
      data: {
        ticketNumber,
        subject: input.subject,
        status: "open",
        companyId,
        contactId: author.contactId,
        createdById: author.userId,
        lastMessageAt: now,
        messages: { create: { body: input.message, authorId: author.userId, createdAt: now } },
      },
      select: { id: true },
    });
  });

  const detail = await getPortalTicket(companyId, ticket.id);
  await notifySupportInbox(detail, { body: input.message, authorName: detail.createdBy.name }, true);
  return detail;
}

/** A client reply: (re)opens an open or answered request; closed ones refuse it (422). */
export async function replyAsClient(companyId: number, id: number, authorId: number, body: string) {
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.supportTicket.updateMany({
      where: { AND: [portalTicketScope(companyId), { id, status: { not: "closed" } }] },
      data: { status: "open", lastMessageAt: now },
    });
    if (claimed.count !== 1) {
      const visible = await tx.supportTicket.findFirst({ where: { AND: [portalTicketScope(companyId), { id }] }, select: { id: true } });
      if (!visible) ticketNotFound();
      throw ApiError.unprocessable(CLOSED_REQUEST_MESSAGE);
    }
    await tx.supportMessage.create({ data: { ticketId: id, body, authorId, createdAt: now } });
  });

  const detail = await getPortalTicket(companyId, id);
  const author = detail.messages[detail.messages.length - 1]?.author;
  await notifySupportInbox(detail, { body, authorName: author?.name ?? detail.createdBy.name }, false);
  return detail;
}

/** Dashboard: requests that aren't closed, with the 3 most recently active. */
export async function openPortalTickets(companyId: number) {
  const where: Prisma.SupportTicketWhereInput = { AND: [portalTicketScope(companyId), { status: { not: "closed" } }] };
  const [count, rows] = await Promise.all([
    prisma.supportTicket.count({ where }),
    prisma.supportTicket.findMany({ where, select: ticketSelect, orderBy: NEWEST_FIRST, take: 3 }),
  ]);
  return { count, recent: rows.map((row) => formatTicket(row, "portal")) };
}
