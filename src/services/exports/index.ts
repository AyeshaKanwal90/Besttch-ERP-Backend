import { prisma } from "../../config/prisma";
import { ApiError } from "../../utils/ApiError";
import { can, CrmActor } from "../crmAccess";
import { getBusinessSettings } from "../settings.service";
import { loadLogoForPdf } from "../settingsLogo.service";
import { ExportDefinition } from "./exportContext";
import { CONTENT_TYPES, ExportDocument, ExportFormat, exportFileName } from "./exportDocument";
import { crmReportExport, shipmentReportExport } from "./teamReportExports";
import { ordersReportExport, revenueExport, stockReportExport } from "./financialReportExports";
import { inventoryExport, invoicesExport, ordersExport } from "./listExports";
import { contactsExport, leadsExport, shipmentsExport } from "./scopedListExports";
import { auditLogsExport } from "./auditLogExport";
import { renderPdf } from "./pdfWriter";
import { renderXlsx } from "./xlsxWriter";

/** Every export, by the name used in GET /exports/:name. */
export const EXPORTS: Record<string, ExportDefinition> = {
  revenue: revenueExport,
  "orders-report": ordersReportExport,
  stock: stockReportExport,
  crm: crmReportExport,
  "shipments-report": shipmentReportExport,
  invoices: invoicesExport,
  orders: ordersExport,
  inventory: inventoryExport,
  shipments: shipmentsExport,
  leads: leadsExport,
  contacts: contactsExport,
  "audit-logs": auditLogsExport,
};

/** One of the view permissions, plus exports.financial for financial data. */
export function canExport(actor: CrmActor, definition: ExportDefinition) {
  return can(actor, ...definition.view) && (!definition.financial || can(actor, "exports.financial"));
}

export function findExport(name: string, actor: CrmActor) {
  const definition = Object.prototype.hasOwnProperty.call(EXPORTS, name) ? EXPORTS[name] : undefined;
  if (!definition) throw ApiError.notFound("Export not found");
  if (!canExport(actor, definition)) throw ApiError.forbidden("You do not have permission to export this data");
  return definition;
}

async function userLabel(user: { id: number; email: string }) {
  const row = await prisma.user.findUnique({ where: { id: user.id }, select: { name: true } }).catch(() => null);
  return row?.name ? `${row.name} (${user.email})` : user.email;
}

/** The PDF with the business header and logo from the settings, as on invoices. */
async function renderExportPdf(doc: ExportDocument) {
  const settings = await getBusinessSettings();
  return renderPdf(doc, settings, await loadLogoForPdf(settings.logoUrl));
}

/** Builds the export for the caller and renders it in the chosen format. */
export async function runExport(
  definition: ExportDefinition,
  format: ExportFormat,
  options: { actor: CrmActor; user: { id: number; email: string }; query: Record<string, unknown>; now?: Date }
) {
  const now = options.now ?? new Date();
  const doc = await definition.build({
    actor: options.actor,
    query: options.query,
    generatedBy: await userLabel(options.user),
    now,
  });
  const body = format === "xlsx" ? await renderXlsx(doc) : await renderExportPdf(doc);
  return { body, contentType: CONTENT_TYPES[format], fileName: exportFileName(doc.name, format, now) };
}
