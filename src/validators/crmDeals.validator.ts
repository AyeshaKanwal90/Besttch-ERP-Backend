import { z } from "zod";
import { listQueryBase, optionalDate, optionalId, optionalText } from "./crm.validator";

export const DEAL_STAGES = ["new", "contacted", "qualified", "won", "lost"] as const;

const money = z.coerce
  .number({ message: "Value must be a number" })
  .finite("Value must be a number")
  .min(0, "Value cannot be negative")
  .max(9999999999.99, "Value is too large");

export const createDealSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200),
  value: money.optional(),
  stage: z.enum(DEAL_STAGES).optional(),
  expectedCloseDate: optionalDate,
  companyId: optionalId,
  contactId: optionalId,
  leadId: optionalId,
  assignedToId: optionalId,
  notes: optionalText(10000),
  lostReason: optionalText(2000),
});

// The stage only changes through the move endpoint.
export const updateDealSchema = createDealSchema.omit({ stage: true }).partial();

export const moveDealSchema = z.object({
  stage: z.enum(DEAL_STAGES, { message: "Choose a pipeline stage" }),
  position: z.coerce.number().int().min(0, "Position cannot be negative").default(0),
  lostReason: optionalText(2000),
});

export const listDealsQuerySchema = listQueryBase.extend({
  stage: z.enum(DEAL_STAGES).optional(),
  assignedToId: z.coerce.number().int().positive().optional(),
  companyId: z.coerce.number().int().positive().optional(),
  contactId: z.coerce.number().int().positive().optional(),
  sort: z.enum(["createdAt", "value", "expectedCloseDate"]).default("createdAt"),
});

export const boardQuerySchema = z.object({
  search: z.string().trim().optional(),
  assignedToId: z.coerce.number().int().positive().optional(),
});
