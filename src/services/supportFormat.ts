import { Prisma } from "@prisma/client";
import { ROLES } from "../constants/roles";
import { fullName, userRefSelect } from "./crmFormat";

/**
 * Selects and response shapes for support tickets, shared by the internal
 * inbox and the client portal. A message is "from the client" when its
 * author has the client role.
 *
 * The portal view hides staff emails (a staff author is { id, name }) and
 * who closed the ticket.
 */

export type TicketView = "internal" | "portal";

const authorSelect = { select: { ...userRefSelect, role: { select: { name: true } } } } as const;

const ticketBaseSelect = {
  id: true,
  ticketNumber: true,
  subject: true,
  status: true,
  companyId: true,
  lastMessageAt: true,
  closedAt: true,
  createdAt: true,
  updatedAt: true,
  company: { select: { id: true, name: true } },
  contact: { select: { id: true, firstName: true, lastName: true } },
  createdBy: { select: userRefSelect },
  closedBy: { select: userRefSelect },
  _count: { select: { messages: true } },
} satisfies Prisma.SupportTicketSelect;

/** List rows: the newest message tells whether the client spoke last. */
export const ticketSelect = {
  ...ticketBaseSelect,
  messages: {
    select: { author: { select: { role: { select: { name: true } } } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 1,
  },
} satisfies Prisma.SupportTicketSelect;

/** Detail: every message, oldest first. */
export const ticketDetailSelect = {
  ...ticketBaseSelect,
  messages: {
    select: { id: true, body: true, createdAt: true, author: authorSelect },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.SupportTicketSelect;

type TicketBaseRow = Prisma.SupportTicketGetPayload<{ select: typeof ticketBaseSelect }>;
export type TicketRow = Prisma.SupportTicketGetPayload<{ select: typeof ticketSelect }>;
export type TicketDetailRow = Prisma.SupportTicketGetPayload<{ select: typeof ticketDetailSelect }>;

const isClient = (author: { role: { name: string } }) => author.role.name === ROLES.CLIENT;

function formatBase(row: TicketBaseRow, lastMessageFromClient: boolean, view: TicketView) {
  return {
    id: row.id,
    ticketNumber: row.ticketNumber,
    subject: row.subject,
    status: row.status,
    company: row.company,
    contact: row.contact ? { id: row.contact.id, fullName: fullName(row.contact) } : null,
    createdBy: row.createdBy,
    messageCount: row._count.messages,
    lastMessageAt: row.lastMessageAt,
    lastMessageFromClient,
    closedAt: row.closedAt,
    ...(view === "internal" ? { closedBy: row.closedBy } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function formatTicket(row: TicketRow, view: TicketView) {
  const last = row.messages[0];
  return formatBase(row, last ? isClient(last.author) : false, view);
}

export function formatTicketDetail(row: TicketDetailRow, view: TicketView) {
  const last = row.messages[row.messages.length - 1];
  return {
    ...formatBase(row, last ? isClient(last.author) : false, view),
    messages: row.messages.map((message) => {
      const fromClient = isClient(message.author);
      const { role, ...ref } = message.author;
      const author =
        view === "portal" && !fromClient ? { id: ref.id, name: ref.name } : { ...ref, role: role.name };
      return { id: message.id, body: message.body, author, fromClient, createdAt: message.createdAt };
    }),
  };
}
