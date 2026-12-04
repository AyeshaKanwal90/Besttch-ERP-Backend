import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { getBusinessSettings } from "./settings.service";
import { ApiError } from "../utils/ApiError";
import { todayDate } from "../utils/dates";
import { money, sumMoney } from "../utils/money";
import { effectiveStatus, formatInvoice, invoiceSelect, statusFilter } from "./erpFormat";

/**
 * Accounts: what was invoiced, paid and is still owed. Invoice figures
 * use the issue date window; payments use their paidAt. Drafts and
 * cancelled invoices are never counted as invoiced.
 */

export interface AccountsWindow {
  /** Date-only values (UTC midnight), both inclusive. */
  from?: Date;
  to?: Date;
}

const BILLED = { status: { notIn: ["draft", "cancelled"] } } satisfies Prisma.InvoiceWhereInput;

/** Start of a date-only value's day in server time. */
const localStart = (date: Date) => new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
const monthKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;

function issueWindow(window: AccountsWindow): Prisma.InvoiceWhereInput {
  return window.from || window.to ? { issueDate: { gte: window.from, lte: window.to } } : {};
}

function paidWindow(window: AccountsWindow): Prisma.PaymentWhereInput {
  if (!window.from && !window.to) return {};
  const end = window.to ? localStart(window.to) : undefined;
  if (end) end.setDate(end.getDate() + 1);
  return { paidAt: { gte: window.from ? localStart(window.from) : undefined, lt: end } };
}

type BilledRow = { companyId: number; status: Parameters<typeof effectiveStatus>[0]["status"]; dueDate: Date; total: Prisma.Decimal; amountPaid: Prisma.Decimal };

/** invoiced / outstanding / overdue figures for a set of billed invoices. */
function figures(rows: BilledRow[], today: Date) {
  const due = (row: BilledRow) => new Prisma.Decimal(row.total).minus(row.amountPaid);
  const open = rows.filter((row) => ["sent", "overdue"].includes(effectiveStatus(row, today)));
  const late = rows.filter((row) => effectiveStatus(row, today) === "overdue");
  return {
    invoiced: money(sumMoney(rows.map((row) => row.total))),
    outstanding: money(sumMoney(open.map(due))),
    overdue: money(sumMoney(late.map(due))),
    openCount: open.length,
    overdueCount: late.length,
  };
}

/** Month buckets: the window's months, or the last 12 including this one. */
function months(window: AccountsWindow, now: Date): string[] {
  const end = window.to ? localStart(window.to) : now;
  const start = window.from
    ? localStart(window.from)
    : new Date(end.getFullYear(), end.getMonth() - 11, 1);
  const keys: string[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  while (cursor <= end && keys.length < 120) {
    keys.push(monthKey(cursor));
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return keys;
}

export async function getOverview(window: AccountsWindow = {}) {
  const now = new Date();
  const today = todayDate(now);
  const range = months(window, now);
  const [firstYear, firstMonth] = range[0].split("-").map(Number);
  // Without an explicit window the chart still covers its 12 months.
  const chartWindow = window.from || window.to ? paidWindow(window) : { paidAt: { gte: new Date(firstYear, firstMonth - 1, 1) } };

  const [billed, draftCount, payments, chartPayments, overdueRows] = await Promise.all([
    prisma.invoice.findMany({
      where: { AND: [BILLED, issueWindow(window)] },
      select: { companyId: true, status: true, dueDate: true, total: true, amountPaid: true, company: { select: { id: true, name: true } } },
    }),
    prisma.invoice.count({ where: { AND: [{ status: "draft" }, issueWindow(window)] } }),
    prisma.payment.findMany({
      where: paidWindow(window),
      select: { amount: true, invoice: { select: { companyId: true, company: { select: { id: true, name: true } } } } },
    }),
    prisma.payment.findMany({ where: chartWindow, select: { amount: true, paidAt: true } }),
    prisma.invoice.findMany({
      where: statusFilter("overdue", today),
      select: invoiceSelect,
      orderBy: [{ dueDate: "asc" }, { id: "asc" }],
      take: 50,
    }),
  ]);

  const totals = figures(billed, today);

  const companies = new Map<number, { id: number; name: string }>();
  for (const row of billed) companies.set(row.company.id, row.company);
  for (const payment of payments) companies.set(payment.invoice.company.id, payment.invoice.company);

  const balances = [...companies.values()]
    .map((company) => {
      const rows = billed.filter((row) => row.companyId === company.id);
      const { invoiced, outstanding, overdue } = figures(rows, today);
      const paid = sumMoney(payments.filter((p) => p.invoice.companyId === company.id).map((p) => p.amount));
      return { company, invoiced, paid: money(paid), outstanding, overdue, invoiceCount: rows.length };
    })
    .sort((a, b) => b.outstanding - a.outstanding || b.invoiced - a.invoiced || a.company.name.localeCompare(b.company.name));

  const byMonth = new Map(range.map((key) => [key, { amounts: [] as Prisma.Decimal[], count: 0 }]));
  for (const payment of chartPayments) {
    const bucket = byMonth.get(monthKey(payment.paidAt));
    if (!bucket) continue;
    bucket.amounts.push(payment.amount);
    bucket.count += 1;
  }

  return {
    // Totals span invoices in any currency; shown in the current business currency.
    currency: (await getBusinessSettings()).currency,
    totals: {
      invoiced: totals.invoiced,
      paid: money(sumMoney(payments.map((p) => p.amount))),
      outstanding: totals.outstanding,
      overdue: totals.overdue,
      draftCount,
      openCount: totals.openCount,
      overdueCount: totals.overdueCount,
    },
    overdueInvoices: overdueRows.map((row) => formatInvoice(row, today)),
    balances,
    paymentsByMonth: range.map((month) => ({
      month,
      amount: money(sumMoney(byMonth.get(month)!.amounts)),
      count: byMonth.get(month)!.count,
    })),
  };
}

/** One company's account, for its detail page. */
export async function getCompanyAccount(id: number) {
  const company = await prisma.company.findUnique({ where: { id }, select: { id: true, name: true } });
  if (!company) throw ApiError.notFound("Company not found");

  const [billed, paid, orderCount] = await Promise.all([
    prisma.invoice.findMany({
      where: { ...BILLED, companyId: id },
      select: { companyId: true, status: true, dueDate: true, total: true, amountPaid: true },
    }),
    prisma.payment.aggregate({ where: { invoice: { companyId: id } }, _sum: { amount: true } }),
    prisma.order.count({ where: { companyId: id } }),
  ]);
  const { invoiced, outstanding, overdue } = figures(billed, todayDate());

  return {
    company,
    invoiced,
    paid: money(paid._sum.amount),
    outstanding,
    overdue,
    invoiceCount: billed.length,
    orderCount,
  };
}

/**
 * The dashboard's ERP block. invoices.view or accounts.view get every
 * figure; orders.view / invoices.view.limited (staff) get the counts with
 * every money figure null. Null without any of these permissions.
 */
export async function getDashboardStats(permissions: Set<string>) {
  const full = permissions.has("invoices.view") || permissions.has("accounts.view");
  const seesOrders = full || permissions.has("orders.view");
  const seesInvoices = full || permissions.has("invoices.view.limited");
  if (!seesOrders && !seesInvoices) return null;

  const now = new Date();
  const today = todayDate(now);
  const thisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);

  const sumOf = (where: Prisma.InvoiceWhereInput) =>
    prisma.invoice.aggregate({ where, _count: { _all: true }, _sum: { total: true, amountPaid: true } });
  const revenue = (where: Prisma.PaymentWhereInput) =>
    full ? prisma.payment.aggregate({ where, _sum: { amount: true } }).then((r) => money(r._sum.amount)) : Promise.resolve(null);

  const [revenueThisMonth, revenueLastMonth, revenueTotal, totalOrders, openOrders, ordersThisMonth, outstanding, overdue, paid] =
    await Promise.all([
      revenue({ paidAt: { gte: thisMonth } }),
      revenue({ paidAt: { gte: lastMonth, lt: thisMonth } }),
      revenue({}),
      seesOrders ? prisma.order.count() : null,
      seesOrders ? prisma.order.count({ where: { status: { in: ["draft", "confirmed"] } } }) : null,
      seesOrders ? prisma.order.count({ where: { createdAt: { gte: thisMonth } } }) : null,
      seesInvoices ? sumOf({ status: { in: ["sent", "overdue"] } }) : null,
      seesInvoices ? sumOf(statusFilter("overdue", today)) : null,
      seesInvoices ? sumOf({ status: "paid" }) : null,
    ]);

  const block = (agg: Awaited<ReturnType<typeof sumOf>> | null, amount: "due" | "total") => {
    if (!agg) return null;
    const value =
      amount === "due"
        ? new Prisma.Decimal(agg._sum.total ?? 0).minus(agg._sum.amountPaid ?? 0)
        : new Prisma.Decimal(agg._sum.total ?? 0);
    return { count: agg._count._all, amount: full ? money(value) : null };
  };

  return {
    revenueThisMonth,
    revenueLastMonth,
    revenueTotal,
    totalOrders,
    openOrders,
    ordersThisMonth,
    outstandingInvoices: block(outstanding, "due"),
    overdueInvoices: block(overdue, "due"),
    paidInvoices: block(paid, "total"),
  };
}
