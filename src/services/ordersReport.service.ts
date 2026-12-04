import { OrderStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { money } from "../utils/money";
import { emptySeries, periodOfTimestamp, ReportRange } from "../utils/reportRange";
import { companyRefSelect, productRefSelect } from "./erpFormat";

/**
 * Orders report, by order createdAt. `count` covers every order; `value`
 * (and the average, series value and top companies) only orders that
 * count as business: confirmed and fulfilled, not drafts or cancelled
 * ones. byStatus gives each status its own count and value.
 */

export interface OrdersReportFilters {
  companyId?: number;
}

const D = (value: Prisma.Decimal.Value = 0) => new Prisma.Decimal(value);
const TOP = 10;
const VALUED: OrderStatus[] = ["confirmed", "fulfilled"];

export async function getOrdersReport(range: ReportRange, filters: OrdersReportFilters = {}) {
  const where: Prisma.OrderWhereInput = {
    createdAt: { gte: range.start, lt: range.end },
    ...(filters.companyId ? { companyId: filters.companyId } : {}),
  };

  const [orders, lines] = await Promise.all([
    prisma.order.findMany({
      where,
      select: { id: true, status: true, subtotal: true, createdAt: true, company: companyRefSelect },
    }),
    prisma.orderLine.findMany({
      where: { order: { ...where, status: { in: VALUED } } },
      select: { quantity: true, lineTotal: true, product: productRefSelect },
    }),
  ]);

  const statuses = new Map(Object.values(OrderStatus).map((status) => [status, { count: 0, value: D() }]));
  const series = emptySeries(range, { count: 0, value: 0 });
  const seriesValue = new Map<string, Prisma.Decimal>();
  const companies = new Map<number, { company: { id: number; name: string }; orders: number; value: Prisma.Decimal }>();

  let value = D();
  let valued = 0;
  for (const order of orders) {
    const status = statuses.get(order.status)!;
    status.count += 1;
    status.value = status.value.plus(order.subtotal);

    const period = periodOfTimestamp(order.createdAt, range.groupBy);
    const row = series.get(period);
    if (row) row.count += 1;

    if (!VALUED.includes(order.status)) continue;
    value = value.plus(order.subtotal);
    valued += 1;
    seriesValue.set(period, (seriesValue.get(period) ?? D()).plus(order.subtotal));
    const company = companies.get(order.company.id) ?? { company: order.company, orders: 0, value: D() };
    company.orders += 1;
    company.value = company.value.plus(order.subtotal);
    companies.set(order.company.id, company);
  }
  for (const [period, sum] of seriesValue) {
    const row = series.get(period);
    if (row) row.value = money(sum);
  }

  const products = new Map<number, { product: { id: number; sku: string; name: string }; quantity: number; value: Prisma.Decimal }>();
  for (const line of lines) {
    const product = products.get(line.product.id) ?? { product: line.product, quantity: 0, value: D() };
    product.quantity += line.quantity;
    product.value = product.value.plus(line.lineTotal);
    products.set(line.product.id, product);
  }

  return {
    range: { from: range.from, to: range.to, groupBy: range.groupBy },
    totals: {
      count: orders.length,
      value: money(value),
      averageValue: valued ? money(value.dividedBy(valued)) : 0,
      byStatus: [...statuses].map(([status, row]) => ({ status, count: row.count, value: money(row.value) })),
    },
    series: [...series.values()],
    topProducts: [...products.values()]
      .sort((a, b) => b.value.cmp(a.value) || b.quantity - a.quantity || a.product.name.localeCompare(b.product.name))
      .slice(0, TOP)
      .map((row) => ({ product: row.product, quantity: row.quantity, value: money(row.value) })),
    topCompanies: [...companies.values()]
      .sort((a, b) => b.value.cmp(a.value) || b.orders - a.orders || a.company.name.localeCompare(b.company.name))
      .slice(0, TOP)
      .map((row) => ({ company: row.company, orders: row.orders, value: money(row.value) })),
  };
}

export type OrdersReport = Awaited<ReturnType<typeof getOrdersReport>>;
