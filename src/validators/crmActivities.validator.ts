import { z } from "zod";

const LINK_FIELDS = ["contactId", "companyId", "leadId", "dealId"] as const;
const id = z.coerce.number().int().positive().optional();

export const createActivitySchema = z
  .object({
    // status_change entries are written by the system only.
    type: z.enum(["note", "call", "email", "meeting"], { message: "Choose note, call, email or meeting" }),
    body: z.string().trim().min(1, "Write something").max(20000),
    occurredAt: z.coerce.date({ message: "Enter a valid date" }).optional(),
    contactId: id,
    companyId: id,
    leadId: id,
    dealId: id,
  })
  .superRefine((activity, ctx) => {
    if (LINK_FIELDS.filter((field) => activity[field]).length !== 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["link"], message: "Attach the activity to exactly one record" });
    }
  });

export const listActivitiesQuerySchema = z
  .object({
    contactId: id,
    companyId: id,
    leadId: id,
    dealId: id,
    type: z.enum(["note", "call", "email", "meeting", "status_change"]).optional(),
    page: z.coerce.number().int().min(1).default(1),
    per_page: z.coerce.number().int().min(1).max(100).default(15),
  })
  .superRefine((query, ctx) => {
    if (LINK_FIELDS.filter((field) => query[field]).length > 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["link"], message: "Filter by one record at a time" });
    }
  });
