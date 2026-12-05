import { prisma } from "../../config/prisma";
import { PermissionName } from "../../constants/permissions";
import { ApiError } from "../../utils/ApiError";
import { CrmActor } from "../crmAccess";
import { getBusinessSettings } from "../settings.service";
import { ExportDocument } from "./exportDocument";

/** The most rows an export may hold; more answers 422. */
export const MAX_EXPORT_ROWS = 10000;

export interface ExportContext {
  actor: CrmActor;
  /** The raw query string values, for the filters line. */
  query: Record<string, unknown>;
  generatedBy: string;
  now: Date;
}

export interface ExportDefinition {
  /** The caller needs at least one of these (e.g. X.view or X.view.assigned). */
  view: PermissionName[];
  /** Financial exports also need exports.financial. */
  financial: boolean;
  build(ctx: ExportContext): Promise<ExportDocument>;
}

export function assertRowLimit(total: number) {
  if (total > MAX_EXPORT_ROWS) throw ApiError.unprocessable("Too many rows - narrow the filters");
}

const LABELS: Record<string, string> = {
  search: "Search",
  status: "Status",
  source: "Source",
  companyId: "Company",
  warehouseId: "Warehouse",
  categoryId: "Category",
  assignedToId: "Assigned to",
  ownerId: "Owner",
  orderId: "Order",
  carrier: "Carrier",
  delayed: "Delayed",
  converted: "Converted",
  lowStock: "Low stock only",
  archived: "Archived",
  from: "From",
  to: "To",
  sort: "Sort",
  direction: "Direction",
  actorId: "User",
  action: "Action",
  entityType: "Entity type",
  entityId: "Entity ID",
};

const HIDDEN = new Set(["format", "page", "per_page"]);

async function nameOf(key: string, id: number): Promise<string | null> {
  const where = { where: { id } };
  switch (key) {
    case "companyId":
      return (await prisma.company.findFirst({ ...where, select: { name: true } }))?.name ?? null;
    case "warehouseId":
      return (await prisma.warehouse.findFirst({ ...where, select: { name: true } }))?.name ?? null;
    case "categoryId":
      return (await prisma.category.findFirst({ ...where, select: { name: true } }))?.name ?? null;
    case "assignedToId":
    case "ownerId":
    case "actorId":
      return (await prisma.user.findFirst({ ...where, select: { name: true } }))?.name ?? null;
    case "orderId":
      return (await prisma.order.findFirst({ ...where, select: { orderNumber: true } }))?.orderNumber ?? null;
    default:
      return null;
  }
}

/**
 * The filters line: the query as the user gave it, with ids turned into
 * names. `skip` leaves out params shown elsewhere (the report range).
 */
export async function describeFilters(query: Record<string, unknown>, skip: string[] = []) {
  const entries = Object.entries(query).filter(
    ([key, value]) => !HIDDEN.has(key) && !skip.includes(key) && value !== undefined && value !== ""
  );
  return Promise.all(
    entries.map(async ([key, value]) => {
      const text = Array.isArray(value) ? value.join(", ") : String(value);
      const id = Number(text);
      const name = Number.isInteger(id) && id > 0 && key.endsWith("Id") ? await nameOf(key, id).catch(() => null) : null;
      return { label: LABELS[key] ?? key, value: name ?? text };
    })
  );
}

/** "2026-11-01 to 2026-11-30", or "All dates" for reports without a default range. */
export function openRange(query: Record<string, unknown>) {
  const from = typeof query.from === "string" && query.from ? query.from : null;
  const to = typeof query.to === "string" && query.to ? query.to : null;
  if (!from && !to) return "All dates";
  return `${from ?? "Beginning"} to ${to ?? "today"}`;
}

/** The parts every export shares. */
export async function baseDocument(
  ctx: ExportContext,
  doc: Pick<ExportDocument, "name" | "title" | "tables"> & Partial<ExportDocument>,
  options: { skipFilters?: string[]; extraFilters?: ExportDocument["filters"] } = {}
): Promise<ExportDocument> {
  const [settings, filters] = await Promise.all([getBusinessSettings(), describeFilters(ctx.query, options.skipFilters)]);
  return {
    filters: [...filters, ...(options.extraFilters ?? [])],
    generatedAt: ctx.now,
    generatedBy: ctx.generatedBy,
    currency: settings.currency,
    ...doc,
  };
}
