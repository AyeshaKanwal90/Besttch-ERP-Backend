import { z } from "zod";
import { listQueryBase, optionalDate, optionalId, optionalText } from "./crm.validator";

export const TASK_STATUSES = ["open", "done"] as const;
export const TASK_PRIORITIES = ["low", "normal", "high"] as const;

const LINK_FIELDS = ["contactId", "companyId", "leadId", "dealId"] as const;

export const createTaskSchema = z
  .object({
    title: z.string().trim().min(1, "Title is required").max(200),
    description: optionalText(10000),
    dueAt: optionalDate,
    priority: z.enum(TASK_PRIORITIES).optional(),
    assignedToId: z.coerce.number().int().positive().optional(),
    contactId: optionalId,
    companyId: optionalId,
    leadId: optionalId,
    dealId: optionalId,
  })
  .superRefine((task, ctx) => {
    if (LINK_FIELDS.filter((field) => task[field]).length > 1) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["link"], message: "Link the task to one record at most" });
    }
  });

export const updateTaskSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(200).optional(),
  description: optionalText(10000),
  dueAt: optionalDate,
  priority: z.enum(TASK_PRIORITIES).optional(),
  status: z.enum(TASK_STATUSES).optional(),
  assignedToId: z.coerce.number().int().positive().optional(),
});

export const listTasksQuerySchema = listQueryBase.extend({
  status: z.enum(TASK_STATUSES).optional(),
  due: z.enum(["overdue", "today", "week"]).optional(),
  assignedToId: z.coerce.number().int().positive().optional(),
  contactId: z.coerce.number().int().positive().optional(),
  companyId: z.coerce.number().int().positive().optional(),
  leadId: z.coerce.number().int().positive().optional(),
  dealId: z.coerce.number().int().positive().optional(),
  sort: z.enum(["dueAt", "createdAt", "priority"]).default("dueAt"),
});
