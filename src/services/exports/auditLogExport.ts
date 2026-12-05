import { prisma } from "../../config/prisma";
import { parseOrThrow } from "../../validators/validate";
import { listAuditLogsQuerySchema } from "../../validators/audit.validator";
import { auditLogSelect, auditLogWhere } from "../audit.service";
import { assertRowLimit, baseDocument, ExportDefinition, MAX_EXPORT_ROWS } from "./exportContext";

/**
 * The audit log as Excel or PDF, with the same filters as GET /audit-logs.
 * The xlsx also carries each entry's meta as compact JSON; the PDF leaves
 * it out (it rarely fits on a line).
 */

/** Excel refuses cells longer than 32,767 characters. */
const MAX_CELL = 32000;

function metaJson(meta: unknown) {
  if (meta === null || meta === undefined) return "";
  const text = JSON.stringify(meta);
  return text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}...` : text;
}

export const auditLogsExport: ExportDefinition = {
  view: ["audit.view"],
  financial: false,
  async build(ctx) {
    const { page: _page, per_page: _perPage, ...filters } = parseOrThrow(listAuditLogsQuerySchema, ctx.query);
    const where = auditLogWhere(filters);
    const total = await prisma.auditLog.count({ where });
    assertRowLimit(total);
    const logs = await prisma.auditLog.findMany({
      where,
      select: auditLogSelect,
      orderBy: [{ at: "desc" }, { id: "desc" }],
      take: MAX_EXPORT_ROWS,
    });

    const rows = logs.map((log) => ({
      at: log.at,
      user: log.actor ? `${log.actor.name} (${log.actorEmail})` : log.actorEmail,
      action: log.action,
      entity: log.entityId ? `${log.entityType} #${log.entityId}` : log.entityType,
      summary: log.summary,
      ip: log.ip ?? "",
      meta: metaJson(log.meta),
    }));

    return baseDocument(ctx, {
      name: "audit-logs",
      title: "Audit log",
      landscape: true,
      totals: [
        { label: "Entries", value: rows.length, type: "number" },
        { label: "Users", value: new Set(rows.map((row) => row.user)).size, type: "number" },
        { label: "Actions", value: new Set(rows.map((row) => row.action)).size, type: "number" },
      ],
      tables: [
        {
          name: "Audit log",
          columns: [
            { header: "Time", key: "at", type: "datetime", width: 17 },
            { header: "User", key: "user", width: 30 },
            { header: "Action", key: "action", width: 24 },
            { header: "Entity", key: "entity", width: 18 },
            { header: "Summary", key: "summary", width: 50 },
            { header: "IP", key: "ip", width: 15 },
            { header: "Meta", key: "meta", width: 60, xlsxOnly: true },
          ],
          rows,
        },
      ],
    });
  },
};
