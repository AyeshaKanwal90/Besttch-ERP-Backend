import { z } from "zod";
import { rangeQuerySchema, ReportRange, resolveRange } from "../utils/reportRange";
import { parseOrThrow } from "./validate";

const blankToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const optionalIdQuery = z.preprocess(blankToUndefined, z.coerce.number().int().positive().optional());

export const revenueReportQuerySchema = rangeQuerySchema.extend({ companyId: optionalIdQuery });
export const ordersReportQuerySchema = rangeQuerySchema.extend({ companyId: optionalIdQuery });
export const stockReportQuerySchema = rangeQuerySchema.extend({
  warehouseId: optionalIdQuery,
  categoryId: optionalIdQuery,
});

/**
 * Parses a report query into its range and filters. The report endpoints
 * and the exports both go through these, so they can't disagree.
 */
function parseReportQuery<T extends { from?: string; to?: string; groupBy?: "day" | "week" | "month" }>(
  schema: z.ZodType<T, any, any>,
  query: unknown
) {
  const { from, to, groupBy, ...filters } = parseOrThrow(schema, query);
  return { range: resolveRange({ from, to, groupBy }) as ReportRange, filters };
}

export const parseRevenueQuery = (query: unknown) => parseReportQuery(revenueReportQuerySchema, query);
export const parseOrdersReportQuery = (query: unknown) => parseReportQuery(ordersReportQuerySchema, query);
export const parseStockReportQuery = (query: unknown) => parseReportQuery(stockReportQuerySchema, query);
