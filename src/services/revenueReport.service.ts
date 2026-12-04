import { PaymentMethod, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { todayDate } from "../utils/dates";
import { money } from "../utils/money";
import { emptySeries, periodOfDay, periodOfTimestamp, ReportRange } from "../utils/reportRange";
import { companyRefSelect, effectiveStatus } from "./erpFormat";
import { getBusinessSettings } from "./settings.service";

/**
 * Revenue report. Invoiced figures come from issued invoices (not drafts,
 * not cancelled) by issue date; paid figures from payments by paidAt.
 * outstanding / overdue are the amounts still due on the invoices issued
 * in the range (overdue: past their due date).
 */

export interface RevenueFilters {
  companyId?: number;
}

const D = (value: Prisma.Decimal.Value = 0) => new Prisma.Decimal(value);
const TOP = 10;

type CompanyRef = { id: number; name: string };
type CompanyBucket = { company: CompanyRef; invoiced: Prisma.Decimal; paid: Prisma.Decimal; outstanding: Prisma.Decimal };

export async function getRevenueReport(range: ReportRange, filters: RevenueFilters = {}) {
  const today = todayDate();
  const byCompanyFilter = filters.companyId ? { companyId: filters.companyId } : {};

  const [settings, invoices, payments] = await Promise.all([
    getBusinessSettings(),
    prisma.invoice.findMany({
      where: {
        status: { notIn: ["draft", "cancelled"] },
        issueDate: { gte: range.fromDate, lte: range.toDate },
        ...byCompanyFilter,
      },
      select: {
        id: true,
        status: true,
        issueDate: true,
        dueDate: true,
        total: true,
        tax: true,
        amountPaid: true,
        company: companyRefSelect,
      },
    }),
    prisma.payment.findMany({
      where: { paidAt: { gte: range.start, lt: range.end }, ...(filters.companyId ? { invoice: byCompanyFilter } : {}) },
      select: { amount: true, method: true, paidAt: true, invoice: { select: { company: companyRefSelect } } },
    }),
  ]);

  const series = emptySeries(range, { invoiced: 0, paid: 0 });
  const seriesSums = new Map<string, { invoiced: Prisma.Decimal; paid: Prisma.Decimal }>();
  const sumsFor = (period: string) => {
    const sums = seriesSums.get(period) ?? { invoiced: D(), paid: D() };
    seriesSums.set(period, sums);
    return sums;
  };

  const companies = new Map<number, CompanyBucket>();
  const companyFor = (company: CompanyRef) => {
    const bucket = companies.get(company.id) ?? { company, invoiced: D(), paid: D(), outstanding: D() };
    companies.set(company.id, bucket);
    return bucket;
  };

  let invoiced = D();
  let tax = D();
  let outstanding = D();
  let overdue = D();
  for (const invoice of invoices) {
    const due = invoice.status === "paid" ? D() : D(invoice.total).minus(invoice.amountPaid);
    invoiced = invoiced.plus(invoice.total);
    tax = tax.plus(invoice.tax);
    outstanding = outstanding.plus(due);
    if (effectiveStatus(invoice, today) === "overdue") overdue = overdue.plus(due);

    const period = sumsFor(periodOfDay(invoice.issueDate, range.groupBy));
    period.invoiced = period.invoiced.plus(invoice.total);
    const company = companyFor(invoice.company);
    company.invoiced = company.invoiced.plus(invoice.total);
    company.outstanding = company.outstanding.plus(due);
  }

  let paid = D();
  const methods = new Map<PaymentMethod, { amount: Prisma.Decimal; count: number }>(
    Object.values(PaymentMethod).map((method) => [method, { amount: D(), count: 0 }])
  );
  for (const payment of payments) {
    paid = paid.plus(payment.amount);
    const period = sumsFor(periodOfTimestamp(payment.paidAt, range.groupBy));
    period.paid = period.paid.plus(payment.amount);
    const company = companyFor(payment.invoice.company);
    company.paid = company.paid.plus(payment.amount);
    const method = methods.get(payment.method)!;
    method.amount = method.amount.plus(payment.amount);
    method.count += 1;
  }

  for (const [period, sums] of seriesSums) {
    const row = series.get(period);
    if (row) Object.assign(row, { invoiced: money(sums.invoiced), paid: money(sums.paid) });
  }

  return {
    range: { from: range.from, to: range.to, groupBy: range.groupBy },
    currency: settings.currency,
    totals: {
      invoiced: money(invoiced),
      paid: money(paid),
      outstanding: money(outstanding),
      overdue: money(overdue),
      taxInvoiced: money(tax),
      invoiceCount: invoices.length,
      paymentCount: payments.length,
    },
    series: [...series.values()],
    byCompany: [...companies.values()]
      .sort((a, b) => b.invoiced.cmp(a.invoiced) || b.paid.cmp(a.paid) || a.company.name.localeCompare(b.company.name))
      .slice(0, TOP)
      .map((row) => ({ company: row.company, invoiced: money(row.invoiced), paid: money(row.paid), outstanding: money(row.outstanding) })),
    byMethod: [...methods].map(([method, row]) => ({ method, amount: money(row.amount), count: row.count })),
  };
}

export type RevenueReport = Awaited<ReturnType<typeof getRevenueReport>>;
