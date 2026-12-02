import { InvoiceStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { daysBetween, todayDate } from "../utils/dates";
import { money, sumMoney } from "../utils/money";
import { pageMeta } from "./crmAccess";
import { effectiveStatus, statusFilter } from "./erpFormat";
import { buildInvoicePdf } from "./invoicePdf.service";

/**
 * Invoices in the client portal. Every function takes the caller's
 * companyId first (from portalAccess, never from the request) and only
 * ever matches that company's issued invoices: drafts don't exist for
 * clients, and anything else answers 404.
 */

export type PortalInvoiceStatus = Exclude<InvoiceStatus, "draft">;

export interface PortalInvoiceParams {
  status?: PortalInvoiceStatus;
  /** Issue date range, both ends inclusive. */
  from?: Date;
  to?: Date;
  page: number;
  perPage: number;
}

/** The company's invoices a client may see: issued ones only. */
export function portalInvoiceScope(companyId: number): Prisma.InvoiceWhereInput {
  return { companyId, status: { not: "draft" } };
}

export const portalInvoiceSelect = {
  id: true,
  number: true,
  status: true,
  currency: true,
  issueDate: true,
  dueDate: true,
  total: true,
  amountPaid: true,
  order: { select: { id: true, orderNumber: true } },
} satisfies Prisma.InvoiceSelect;

const portalInvoiceDetailSelect = {
  ...portalInvoiceSelect,
  subtotal: true,
  taxRate: true,
  tax: true,
  notes: true,
  lines: {
    select: { description: true, quantity: true, unitPrice: true, lineTotal: true },
    orderBy: { id: "asc" },
  },
  payments: {
    select: { amount: true, method: true, paidAt: true, reference: true },
    orderBy: [{ paidAt: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.InvoiceSelect;

type PortalInvoiceRow = Prisma.InvoiceGetPayload<{ select: typeof portalInvoiceSelect }>;
type PortalInvoiceDetailRow = Prisma.InvoiceGetPayload<{ select: typeof portalInvoiceDetailSelect }>;

export function formatPortalInvoice(row: PortalInvoiceRow, today = todayDate()) {
  const status = effectiveStatus(row, today);
  return {
    id: row.id,
    number: row.number,
    status,
    issueDate: row.issueDate,
    dueDate: row.dueDate,
    total: money(row.total),
    amountPaid: money(row.amountPaid),
    amountDue: money(new Prisma.Decimal(row.total).minus(row.amountPaid)),
    daysOverdue: status === "overdue" ? Math.max(0, daysBetween(row.dueDate, today)) : 0,
    currency: row.currency,
    order: row.order,
  };
}

function formatPortalInvoiceDetail(row: PortalInvoiceDetailRow, today = todayDate()) {
  return {
    ...formatPortalInvoice(row, today),
    subtotal: money(row.subtotal),
    taxRate: money(row.taxRate),
    tax: money(row.tax),
    notes: row.notes,
    lines: row.lines.map((line) => ({
      description: line.description,
      quantity: money(line.quantity),
      unitPrice: money(line.unitPrice),
      lineTotal: money(line.lineTotal),
    })),
    payments: row.payments.map((payment) => ({
      amount: money(payment.amount),
      method: payment.method,
      paidAt: payment.paidAt,
      reference: payment.reference,
    })),
  };
}

function notFound(): never {
  throw ApiError.notFound("Invoice not found");
}

/** Newest issue date first. */
export async function listPortalInvoices(companyId: number, params: PortalInvoiceParams) {
  const today = todayDate();
  const where: Prisma.InvoiceWhereInput = {
    AND: [
      portalInvoiceScope(companyId),
      params.status ? statusFilter(params.status, today) : {},
      params.from || params.to ? { issueDate: { gte: params.from, lte: params.to } } : {},
    ],
  };
  const [total, rows] = await Promise.all([
    prisma.invoice.count({ where }),
    prisma.invoice.findMany({
      where,
      select: portalInvoiceSelect,
      orderBy: [{ issueDate: "desc" }, { id: "desc" }],
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);
  return { invoices: rows.map((row) => formatPortalInvoice(row, today)), meta: pageMeta(params.page, params.perPage, total) };
}

export async function getPortalInvoice(companyId: number, id: number) {
  const row = await prisma.invoice.findFirst({
    where: { AND: [portalInvoiceScope(companyId), { id }] },
    select: portalInvoiceDetailSelect,
  });
  if (!row) notFound();
  return formatPortalInvoiceDetail(row);
}

/** The same PDF as the internal download, for one of the company's issued invoices. */
export async function getPortalInvoicePdf(companyId: number, id: number) {
  const visible = await prisma.invoice.findFirst({ where: { AND: [portalInvoiceScope(companyId), { id }] }, select: { id: true } });
  if (!visible) notFound();
  return buildInvoicePdf(visible.id);
}

/** What the company still owes: open (sent/overdue) invoices, and the overdue part. */
export async function getPortalBalance(companyId: number) {
  const today = todayDate();
  const rows = await prisma.invoice.findMany({
    where: { companyId, status: { in: ["sent", "overdue"] } },
    select: { status: true, dueDate: true, total: true, amountPaid: true },
  });
  const due = (row: (typeof rows)[number]) => new Prisma.Decimal(row.total).minus(row.amountPaid);
  const late = rows.filter((row) => effectiveStatus(row, today) === "overdue");
  return {
    outstanding: money(sumMoney(rows.map(due))),
    overdue: money(sumMoney(late.map(due))),
    overdueCount: late.length,
  };
}

/** The company's 5 most recently issued invoices. */
export async function recentPortalInvoices(companyId: number, take = 5) {
  const rows = await prisma.invoice.findMany({
    where: portalInvoiceScope(companyId),
    select: portalInvoiceSelect,
    orderBy: [{ issueDate: "desc" }, { id: "desc" }],
    take,
  });
  const today = todayDate();
  return rows.map((row) => formatPortalInvoice(row, today));
}
