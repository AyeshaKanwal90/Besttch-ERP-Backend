import { prisma } from "../config/prisma";
import { formatUsd } from "../utils/money";
import { recordLink, userRefSelect } from "./crmFormat";

/**
 * The super admin's activity feed: the latest events across the system,
 * merged from the tables that already record them. Each source gives its
 * newest rows; the merge keeps the newest overall.
 */

export type ActivityType = "invoice" | "payment" | "order" | "stock" | "shipment" | "support" | "crm" | "user";

export interface ActivityEntry {
  type: ActivityType;
  at: Date;
  user: { id: number; name: string; email: string } | null;
  summary: string;
  link: string;
}

const LIMIT = 30;
const user = { select: userRefSelect };
const newest = (field: string) => ({ orderBy: [{ [field]: "desc" as const }, { id: "desc" as const }], take: LIMIT });

const invoiceLabel = (invoice: { id: number; number: string | null }) => invoice.number ?? `Draft invoice #${invoice.id}`;

const SHIPMENT_EVENTS: Record<string, string> = {
  created: "created",
  delay_flagged: "flagged as delayed",
  delay_cleared: "no longer delayed",
  note: "note added",
  assigned: "assignee changed",
};

const CRM_LINKS = { contact: "contacts", company: "companies", lead: "leads" } as const;

export async function getRecentActivity(limit = LIMIT): Promise<ActivityEntry[]> {
  const [history, payments, created, confirmed, adjustments, events, messages, activities, users] = await Promise.all([
    prisma.invoiceStatusHistory.findMany({
      select: { id: true, fromStatus: true, toStatus: true, createdAt: true, user, invoice: { select: { id: true, number: true } } },
      ...newest("createdAt"),
    }),
    prisma.payment.findMany({
      select: { id: true, amount: true, method: true, createdAt: true, recordedBy: user, invoice: { select: { id: true, number: true } } },
      ...newest("createdAt"),
    }),
    prisma.order.findMany({
      select: { id: true, orderNumber: true, createdAt: true, createdBy: user, company: { select: { name: true } } },
      ...newest("createdAt"),
    }),
    prisma.order.findMany({
      where: { confirmedAt: { not: null } },
      select: { id: true, orderNumber: true, confirmedAt: true },
      ...newest("confirmedAt"),
    }),
    prisma.stockAdjustment.findMany({
      where: { status: "approved", reviewedAt: { not: null } },
      select: { id: true, type: true, reason: true, reviewedAt: true, reviewedBy: user },
      ...newest("reviewedAt"),
    }),
    prisma.shipmentEvent.findMany({
      select: { id: true, type: true, fromStatus: true, toStatus: true, at: true, user, shipment: { select: { id: true, shipmentNumber: true } } },
      ...newest("at"),
    }),
    prisma.supportMessage.findMany({
      select: { id: true, createdAt: true, author: user, ticket: { select: { id: true, ticketNumber: true, subject: true } } },
      ...newest("createdAt"),
    }),
    prisma.activity.findMany({
      select: {
        id: true,
        type: true,
        createdAt: true,
        user,
        contact: { select: { id: true, firstName: true, lastName: true, deletedAt: true } },
        company: { select: { id: true, name: true, deletedAt: true } },
        lead: { select: { id: true, name: true, deletedAt: true } },
        deal: { select: { id: true, title: true, deletedAt: true } },
      },
      ...newest("createdAt"),
    }),
    prisma.user.findMany({
      where: { deletedAt: null },
      select: { id: true, name: true, createdAt: true, role: { select: { name: true } } },
      ...newest("createdAt"),
    }),
  ]);

  const entries: ActivityEntry[] = [
    ...history.map((row) => ({
      type: "invoice" as const,
      at: row.createdAt,
      user: row.user,
      summary: row.fromStatus
        ? `${invoiceLabel(row.invoice)}: ${row.fromStatus} -> ${row.toStatus}`
        : `${invoiceLabel(row.invoice)} created`,
      link: `/dashboard/erp/invoices/${row.invoice.id}`,
    })),
    ...payments.map((row) => ({
      type: "payment" as const,
      at: row.createdAt,
      user: row.recordedBy,
      summary: `Payment of ${formatUsd(row.amount)} (${row.method.replace("_", " ")}) on ${invoiceLabel(row.invoice)}`,
      link: `/dashboard/erp/invoices/${row.invoice.id}`,
    })),
    ...created.map((row) => ({
      type: "order" as const,
      at: row.createdAt,
      user: row.createdBy,
      summary: `Order ${row.orderNumber} created for ${row.company.name}`,
      link: `/dashboard/erp/orders/${row.id}`,
    })),
    ...confirmed.map((row) => ({
      type: "order" as const,
      at: row.confirmedAt!,
      user: null,
      summary: `Order ${row.orderNumber} confirmed`,
      link: `/dashboard/erp/orders/${row.id}`,
    })),
    ...adjustments.map((row) => ({
      type: "stock" as const,
      at: row.reviewedAt!,
      user: row.reviewedBy,
      summary: `Stock adjustment #${row.id} (${row.type}) approved: ${row.reason}`,
      link: "/dashboard/inventory/adjustments",
    })),
    ...events.map((row) => ({
      type: "shipment" as const,
      at: row.at,
      user: row.user,
      summary:
        row.type === "status_change"
          ? `${row.shipment.shipmentNumber}: ${row.fromStatus ?? "new"} -> ${row.toStatus}`
          : `${row.shipment.shipmentNumber} ${SHIPMENT_EVENTS[row.type] ?? row.type}`,
      link: `/dashboard/logistics/shipments/${row.shipment.id}`,
    })),
    ...messages.map((row) => ({
      type: "support" as const,
      at: row.createdAt,
      user: row.author,
      summary: `Message on ${row.ticket.ticketNumber}: ${row.ticket.subject}`,
      link: `/dashboard/support/${row.ticket.id}`,
    })),
    ...activities.map((row) => {
      const target = recordLink(row);
      const path = !target ? "/dashboard/crm" : target.type === "deal" ? "/dashboard/crm/pipeline" : `/dashboard/crm/${CRM_LINKS[target.type]}/${target.id}`;
      return {
        type: "crm" as const,
        at: row.createdAt,
        user: row.user,
        summary: `${row.type.replace("_", " ")} logged${target ? ` on ${target.label}` : ""}`,
        link: path,
      };
    }),
    ...users.map((row) => ({
      type: "user" as const,
      at: row.createdAt,
      user: null,
      summary: `User ${row.name} (${row.role.name.replace("_", " ")}) created`,
      link: "/dashboard/users-roles",
    })),
  ];

  return entries.sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, limit);
}
