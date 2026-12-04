import { parseOrThrow } from "../../validators/validate";
import { reportSummaryQuerySchema } from "../../validators/crmReports.validator";
import { reportQuerySchema } from "../../validators/shipments.validator";
import { getSummary as getCrmSummary } from "../crmReports.service";
import { getHistory, getSummary as getShipmentSummary } from "../shipmentReports.service";
import { assertRowLimit, baseDocument, ExportDefinition, MAX_EXPORT_ROWS, openRange } from "./exportContext";

/**
 * Exports of the CRM and shipment reports, scoped exactly like their JSON
 * endpoints: `.team` users only get records assigned to them.
 */

const scopeLine = (scope: "all" | "mine") => ({ label: "Scope", value: scope === "all" ? "All records" : "Assigned to you" });

export const crmReportExport: ExportDefinition = {
  view: ["crm.reports.view", "crm.reports.view.team"],
  financial: false,
  async build(ctx) {
    const query = parseOrThrow(reportSummaryQuerySchema, ctx.query);
    const report = await getCrmSummary(ctx.actor, query);
    return baseDocument(
      ctx,
      {
        name: "crm",
        title: "CRM report",
        range: openRange(ctx.query),
        totals: [
          { label: "Leads", value: report.conversion.total, type: "number" },
          { label: "Converted", value: report.conversion.converted, type: "number" },
          { label: "Conversion rate", value: report.conversion.rate, type: "percent" },
          { label: "Open deals", value: report.pipeline.openCount, type: "number" },
          { label: "Open pipeline value", value: report.pipeline.openValue, type: "money" },
          { label: "Won", value: report.wonLost.won, type: "number" },
          { label: "Lost", value: report.wonLost.lost, type: "number" },
          { label: "Win rate", value: report.wonLost.winRate, type: "percent" },
          { label: "Won value", value: report.wonLost.wonValue, type: "money" },
        ],
        tables: [
          {
            name: "Leads by source",
            columns: [
              { header: "Source", key: "source" },
              { header: "Leads", key: "count", type: "number" },
            ],
            rows: report.leadsBySource,
          },
          {
            name: "Leads by status",
            columns: [
              { header: "Status", key: "status" },
              { header: "Leads", key: "count", type: "number" },
            ],
            rows: report.leadsByStatus,
          },
          {
            name: "Pipeline",
            columns: [
              { header: "Stage", key: "stage" },
              { header: "Deals", key: "count", type: "number" },
              { header: "Value", key: "value", type: "money" },
            ],
            rows: report.pipeline.byStage,
          },
        ],
      },
      { skipFilters: ["from", "to"], extraFilters: [scopeLine(report.scope)] }
    );
  },
};

export const shipmentReportExport: ExportDefinition = {
  view: ["shipment_reports.view", "shipment_reports.view.team"],
  financial: false,
  async build(ctx) {
    const query = parseOrThrow(reportQuerySchema, ctx.query);
    const [report, history] = await Promise.all([
      getShipmentSummary(ctx.actor, query),
      getHistory(ctx.actor, { from: query.from, to: query.to, page: 1, perPage: MAX_EXPORT_ROWS }),
    ]);
    assertRowLimit(history.meta.total);
    const { totals } = report;
    return baseDocument(
      ctx,
      {
        name: "shipments-report",
        title: "Shipments report",
        range: openRange(ctx.query),
        landscape: true,
        totals: [
          { label: "Created", value: totals.created, type: "number" },
          { label: "Pending", value: totals.pending, type: "number" },
          { label: "Packed", value: totals.packed, type: "number" },
          { label: "In transit", value: totals.inTransit, type: "number" },
          { label: "Delivered", value: totals.delivered, type: "number" },
          { label: "Delayed now", value: totals.delayed, type: "number" },
          { label: "Ever delayed", value: totals.everDelayed, type: "number" },
          { label: "On-time rate", value: totals.onTimeRate, type: "percent" },
          { label: "Avg transit days", value: totals.avgTransitDays, type: "number" },
          { label: "Avg fulfilment days", value: totals.avgFulfilmentDays, type: "number" },
        ],
        tables: [
          {
            name: "By carrier",
            columns: [
              { header: "Carrier", key: "carrier", width: 20 },
              { header: "Shipments", key: "shipments", type: "number" },
              { header: "Delivered", key: "delivered", type: "number" },
              { header: "On time", key: "onTime", type: "number" },
              { header: "On-time rate", key: "onTimeRate", type: "percent" },
              { header: "Avg transit days", key: "avgTransitDays", type: "number" },
              { header: "Delayed", key: "delayed", type: "number" },
            ],
            rows: report.byCarrier,
          },
          {
            name: "By week",
            columns: [
              { header: "Week of", key: "period" },
              { header: "Created", key: "created", type: "number" },
              { header: "Shipped", key: "shipped", type: "number" },
              { header: "Delivered", key: "delivered", type: "number" },
              { header: "Delayed", key: "delayed", type: "number" },
            ],
            rows: report.byPeriod,
          },
          {
            name: "Status history",
            columns: [
              { header: "At", key: "at", type: "datetime", width: 18 },
              { header: "Shipment", key: "shipment", width: 16 },
              { header: "Event", key: "type", width: 14 },
              { header: "From", key: "fromStatus", width: 10 },
              { header: "To", key: "toStatus", width: 10 },
              { header: "Note", key: "note", width: 40 },
              { header: "By", key: "user", width: 20 },
            ],
            rows: history.events.map((event) => ({
              ...event,
              shipment: event.shipment.shipmentNumber,
              user: event.user?.name ?? "System",
            })),
          },
        ],
      },
      { skipFilters: ["from", "to"], extraFilters: [scopeLine(report.scope)] }
    );
  },
};
