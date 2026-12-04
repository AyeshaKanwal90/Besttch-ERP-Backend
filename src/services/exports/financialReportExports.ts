import { describeRange } from "../../utils/reportRange";
import { parseOrdersReportQuery, parseRevenueQuery, parseStockReportQuery } from "../../validators/reports.validator";
import { getOrdersReport } from "../ordersReport.service";
import { getRevenueReport } from "../revenueReport.service";
import { getStockReport } from "../stockReport.service";
import { baseDocument, ExportDefinition } from "./exportContext";

/**
 * Exports of the financial reports. Each parses the query and loads the
 * data exactly like its JSON endpoint (/reports/revenue, /orders, /stock).
 */

const RANGE_PARAMS = ["from", "to", "groupBy"];

export const revenueExport: ExportDefinition = {
  view: ["erp_reports.view"],
  financial: true,
  async build(ctx) {
    const { range, filters } = parseRevenueQuery(ctx.query);
    const report = await getRevenueReport(range, filters);
    const { totals } = report;
    return baseDocument(
      ctx,
      {
        name: "revenue",
        title: "Revenue report",
        range: describeRange(report.range),
        currency: report.currency,
        totals: [
          { label: "Invoiced", value: totals.invoiced, type: "money" },
          { label: "Paid", value: totals.paid, type: "money" },
          { label: "Outstanding", value: totals.outstanding, type: "money" },
          { label: "Overdue", value: totals.overdue, type: "money" },
          { label: "Tax invoiced", value: totals.taxInvoiced, type: "money" },
          { label: "Invoices", value: totals.invoiceCount, type: "number" },
          { label: "Payments", value: totals.paymentCount, type: "number" },
        ],
        tables: [
          {
            name: "Series",
            columns: [
              { header: "Period", key: "period" },
              { header: "Invoiced", key: "invoiced", type: "money" },
              { header: "Paid", key: "paid", type: "money" },
            ],
            rows: report.series,
          },
          {
            name: "By company",
            columns: [
              { header: "Company", key: "company", width: 30 },
              { header: "Invoiced", key: "invoiced", type: "money" },
              { header: "Paid", key: "paid", type: "money" },
              { header: "Outstanding", key: "outstanding", type: "money" },
            ],
            rows: report.byCompany.map((row) => ({ ...row, company: row.company.name })),
          },
          {
            name: "By method",
            columns: [
              { header: "Method", key: "method" },
              { header: "Amount", key: "amount", type: "money" },
              { header: "Payments", key: "count", type: "number" },
            ],
            rows: report.byMethod,
          },
        ],
      },
      { skipFilters: RANGE_PARAMS }
    );
  },
};

export const ordersReportExport: ExportDefinition = {
  view: ["erp_reports.view"],
  financial: true,
  async build(ctx) {
    const { range, filters } = parseOrdersReportQuery(ctx.query);
    const report = await getOrdersReport(range, filters);
    return baseDocument(
      ctx,
      {
        name: "orders-report",
        title: "Orders report",
        range: describeRange(report.range),
        totals: [
          { label: "Orders", value: report.totals.count, type: "number" },
          { label: "Value (confirmed + fulfilled)", value: report.totals.value, type: "money" },
          { label: "Average value", value: report.totals.averageValue, type: "money" },
        ],
        tables: [
          {
            name: "Series",
            columns: [
              { header: "Period", key: "period" },
              { header: "Orders", key: "count", type: "number" },
              { header: "Value", key: "value", type: "money" },
            ],
            rows: report.series,
          },
          {
            name: "By status",
            columns: [
              { header: "Status", key: "status" },
              { header: "Orders", key: "count", type: "number" },
              { header: "Value", key: "value", type: "money" },
            ],
            rows: report.totals.byStatus,
          },
          {
            name: "Top products",
            columns: [
              { header: "SKU", key: "sku" },
              { header: "Product", key: "name", width: 30 },
              { header: "Quantity", key: "quantity", type: "number" },
              { header: "Value", key: "value", type: "money" },
            ],
            rows: report.topProducts.map((row) => ({ ...row.product, quantity: row.quantity, value: row.value })),
          },
          {
            name: "Top companies",
            columns: [
              { header: "Company", key: "company", width: 30 },
              { header: "Orders", key: "orders", type: "number" },
              { header: "Value", key: "value", type: "money" },
            ],
            rows: report.topCompanies.map((row) => ({ ...row, company: row.company.name })),
          },
        ],
      },
      { skipFilters: RANGE_PARAMS }
    );
  },
};

export const stockReportExport: ExportDefinition = {
  view: ["inventory_reports.view"],
  financial: true,
  async build(ctx) {
    const { range, filters } = parseStockReportQuery(ctx.query);
    const report = await getStockReport(range, filters);
    const { valuation } = report;
    const valueColumns = [
      { header: "Units", key: "units", type: "number" as const },
      { header: "Value", key: "value", type: "money" as const },
    ];
    return baseDocument(
      ctx,
      {
        name: "stock",
        title: "Stock report",
        range: describeRange(report.range),
        totals: [
          { label: "Stock value (now)", value: valuation.totalValue, type: "money" },
          { label: "Units in stock", value: valuation.totalUnits, type: "number" },
          { label: "Units in", value: report.movements.in, type: "number" },
          { label: "Units out", value: report.movements.out, type: "number" },
          { label: "Low stock products", value: report.lowStockCount, type: "number" },
          { label: "Out of stock products", value: report.outOfStockCount, type: "number" },
        ],
        tables: [
          {
            name: "Series",
            columns: [
              { header: "Period", key: "period" },
              { header: "In", key: "in", type: "number" },
              { header: "Out", key: "out", type: "number" },
            ],
            rows: report.series,
          },
          {
            name: "By reason",
            columns: [
              { header: "Reason", key: "reason" },
              { header: "Quantity", key: "quantity", type: "number" },
            ],
            rows: report.movements.byReason,
          },
          {
            name: "By product",
            columns: [{ header: "SKU", key: "sku" }, { header: "Product", key: "name", width: 30 }, ...valueColumns],
            rows: valuation.byProduct.map((row) => ({ ...row.product, units: row.units, value: row.value })),
          },
          {
            name: "By warehouse",
            columns: [{ header: "Code", key: "code" }, { header: "Warehouse", key: "name", width: 25 }, ...valueColumns],
            rows: valuation.byWarehouse.map((row) => ({ ...row.warehouse, units: row.units, value: row.value })),
          },
          {
            name: "By category",
            columns: [{ header: "Category", key: "category", width: 25 }, ...valueColumns],
            rows: valuation.byCategory.map((row) => ({ category: row.category?.name ?? "Uncategorised", units: row.units, value: row.value })),
          },
        ],
      },
      { skipFilters: RANGE_PARAMS }
    );
  },
};
