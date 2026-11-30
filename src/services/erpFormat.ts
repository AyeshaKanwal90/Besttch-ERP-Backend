import { InvoiceStatus, Prisma } from "@prisma/client";
import { money } from "../utils/money";
import { daysBetween, todayDate } from "../utils/dates";
import { fullName, userRefSelect } from "./crmFormat";

/**
 * Selects and response shapes shared by the order, invoice and accounts
 * services. Financial records keep pointing at their company and contact
 * even after those are archived in the CRM.
 */

export const companyRefSelect = { select: { id: true, name: true } } as const;
export const contactRefSelect = { select: { id: true, firstName: true, lastName: true, email: true } } as const;
export const productRefSelect = { select: { id: true, sku: true, name: true } } as const;

export function contactRef(contact: { id: number; firstName: string; lastName: string | null; email: string | null } | null) {
  return contact ? { id: contact.id, fullName: fullName(contact), email: contact.email } : null;
}

// ------------------------------------------------------------ invoice status

/**
 * The status reported to clients: a `sent` invoice whose due date is
 * before today (server time zone) is overdue, even before the nightly
 * job has stored that.
 */
export function effectiveStatus(row: { status: InvoiceStatus; dueDate: Date }, today = todayDate()): InvoiceStatus {
  return row.status === "sent" && row.dueDate < today ? "overdue" : row.status;
}

/** Prisma filter for an effective status (see effectiveStatus). */
export function statusFilter(status: InvoiceStatus, today = todayDate()): Prisma.InvoiceWhereInput {
  if (status === "overdue") return { OR: [{ status: "overdue" }, { status: "sent", dueDate: { lt: today } }] };
  if (status === "sent") return { status: "sent", dueDate: { gte: today } };
  return { status };
}

// --------------------------------------------------------------------- orders

export const orderSelect = {
  id: true,
  orderNumber: true,
  status: true,
  notes: true,
  subtotal: true,
  companyId: true,
  contactId: true,
  confirmedAt: true,
  fulfilledAt: true,
  cancelledAt: true,
  cancelReason: true,
  createdAt: true,
  updatedAt: true,
  company: companyRefSelect,
  contact: contactRefSelect,
  createdBy: { select: userRefSelect },
  _count: { select: { lines: true } },
  // The latest invoice that isn't cancelled.
  invoices: {
    where: { status: { not: "cancelled" } },
    select: { id: true, number: true, status: true, dueDate: true },
    orderBy: { id: "desc" },
    take: 1,
  },
  // The latest shipment (an order has at most one).
  shipments: {
    select: { id: true, shipmentNumber: true, status: true },
    orderBy: { id: "desc" },
    take: 1,
  },
} satisfies Prisma.OrderSelect;

export const orderDetailSelect = {
  ...orderSelect,
  lines: {
    select: {
      id: true,
      productId: true,
      quantity: true,
      unitPrice: true,
      lineTotal: true,
      itemIds: true,
      product: productRefSelect,
    },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.OrderSelect;

export type OrderRow = Prisma.OrderGetPayload<{ select: typeof orderSelect }>;
export type OrderDetailRow = Prisma.OrderGetPayload<{ select: typeof orderDetailSelect }>;

export function formatOrder(row: OrderRow) {
  const invoice = row.invoices[0];
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    status: row.status,
    company: row.company,
    contact: contactRef(row.contact),
    notes: row.notes,
    subtotal: money(row.subtotal),
    lineCount: row._count.lines,
    invoice: invoice ? { id: invoice.id, number: invoice.number, status: effectiveStatus(invoice) } : null,
    shipment: row.shipments[0] ?? null,
    createdBy: row.createdBy,
    confirmedAt: row.confirmedAt,
    fulfilledAt: row.fulfilledAt,
    cancelledAt: row.cancelledAt,
    cancelReason: row.cancelReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** `stock` maps productId to { inStock, available } for this order. */
export function formatOrderDetail(row: OrderDetailRow, stock: Map<number, { inStock: number; available: number }>) {
  return {
    ...formatOrder(row),
    lines: row.lines.map((line) => ({
      id: line.id,
      product: line.product,
      quantity: line.quantity,
      unitPrice: money(line.unitPrice),
      lineTotal: money(line.lineTotal),
      inStock: stock.get(line.productId)?.inStock ?? 0,
      available: stock.get(line.productId)?.available ?? 0,
      itemIds: line.itemIds,
    })),
  };
}

// ------------------------------------------------------------------- invoices

export const invoiceSelect = {
  id: true,
  number: true,
  status: true,
  currency: true,
  companyId: true,
  orderId: true,
  contactId: true,
  issueDate: true,
  dueDate: true,
  subtotal: true,
  taxRate: true,
  tax: true,
  total: true,
  amountPaid: true,
  notes: true,
  sentAt: true,
  paidAt: true,
  cancelledAt: true,
  createdAt: true,
  updatedAt: true,
  company: companyRefSelect,
  contact: contactRefSelect,
  order: { select: { id: true, orderNumber: true } },
  createdBy: { select: userRefSelect },
} satisfies Prisma.InvoiceSelect;

export const invoiceDetailSelect = {
  ...invoiceSelect,
  company: { select: { id: true, name: true, email: true, phone: true, address: true } },
  lines: {
    select: {
      id: true,
      productId: true,
      description: true,
      quantity: true,
      unitPrice: true,
      lineTotal: true,
      product: productRefSelect,
    },
    orderBy: { id: "asc" },
  },
  payments: {
    select: {
      id: true,
      amount: true,
      method: true,
      paidAt: true,
      reference: true,
      notes: true,
      createdAt: true,
      recordedBy: { select: userRefSelect },
    },
    orderBy: [{ paidAt: "asc" }, { id: "asc" }],
  },
  history: {
    select: { id: true, fromStatus: true, toStatus: true, note: true, createdAt: true, user: { select: userRefSelect } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.InvoiceSelect;

export type InvoiceRow = Prisma.InvoiceGetPayload<{ select: typeof invoiceSelect }>;
export type InvoiceDetailRow = Prisma.InvoiceGetPayload<{ select: typeof invoiceDetailSelect }>;

export function formatInvoice(row: InvoiceRow, today = todayDate()) {
  const status = effectiveStatus(row, today);
  return {
    id: row.id,
    number: row.number,
    status,
    currency: row.currency,
    company: { id: row.company.id, name: row.company.name },
    contact: contactRef(row.contact),
    order: row.order,
    issueDate: row.issueDate,
    dueDate: row.dueDate,
    subtotal: money(row.subtotal),
    taxRate: money(row.taxRate),
    tax: money(row.tax),
    total: money(row.total),
    amountPaid: money(row.amountPaid),
    amountDue: money(new Prisma.Decimal(row.total).minus(row.amountPaid)),
    daysOverdue: status === "overdue" ? Math.max(0, daysBetween(row.dueDate, today)) : 0,
    notes: row.notes,
    sentAt: row.sentAt,
    paidAt: row.paidAt,
    cancelledAt: row.cancelledAt,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function formatInvoiceDetail(row: InvoiceDetailRow, today = todayDate()) {
  return {
    ...formatInvoice(row, today),
    company: row.company,
    lines: row.lines.map((line) => ({
      id: line.id,
      product: line.product,
      description: line.description,
      quantity: money(line.quantity),
      unitPrice: money(line.unitPrice),
      lineTotal: money(line.lineTotal),
    })),
    payments: row.payments.map((payment) => ({
      id: payment.id,
      amount: money(payment.amount),
      method: payment.method,
      paidAt: payment.paidAt,
      reference: payment.reference,
      notes: payment.notes,
      recordedBy: payment.recordedBy,
      createdAt: payment.createdAt,
    })),
    history: row.history,
  };
}
