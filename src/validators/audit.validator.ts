import { z } from "zod";
import { queryDateFrom, queryDateTo } from "./crm.validator";

const blankToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const optionalText = (max: number) => z.preprocess(blankToUndefined, z.string().trim().max(max).optional());

export const listAuditLogsQuerySchema = z.object({
  actorId: z.preprocess(blankToUndefined, z.coerce.number().int().positive().optional()),
  // Exact ("invoice.issued") or a prefix ending in a dot ("invoice.").
  action: optionalText(60),
  entityType: optionalText(40),
  entityId: optionalText(64),
  from: queryDateFrom,
  to: queryDateTo,
  search: optionalText(200),
  page: z.coerce.number().int().min(1).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(25),
});
