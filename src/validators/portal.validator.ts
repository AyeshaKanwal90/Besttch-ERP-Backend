import { z } from "zod";
import { queryDateOnly } from "./erp.validator";
import { optionalText, queryDateFrom, queryDateTo } from "./crm.validator";

/** Client portal (/api/portal) and support inbox (/api/support) validators. */

const blankToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(15),
});

const optionalEnum = <const T extends [string, ...string[]]>(values: T) =>
  z.preprocess(blankToUndefined, z.enum(values, { message: `Must be one of: ${values.join(", ")}` }).optional());

export const portalInvoicesQuerySchema = pageQuery.extend({
  status: optionalEnum(["sent", "overdue", "paid", "cancelled"]),
  from: queryDateOnly,
  to: queryDateOnly,
});

export const portalOrdersQuerySchema = pageQuery.extend({
  status: optionalEnum(["confirmed", "fulfilled", "cancelled"]),
});

export const portalShipmentsQuerySchema = pageQuery.extend({
  status: optionalEnum(["pending", "packed", "shipped", "delivered"]),
});

export const ticketStatusQuery = optionalEnum(["open", "answered", "closed"]);

export const portalTicketsQuerySchema = pageQuery.extend({
  status: ticketStatusQuery,
});

export const updatePortalMeSchema = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters").max(150).optional(),
    phone: optionalText(30),
    contact: z
      .object({
        firstName: z.string().trim().min(1, "First name is required").max(100).optional(),
        lastName: optionalText(100),
        phone: optionalText(30),
        jobTitle: optionalText(150),
      })
      .optional(),
  });
// Anything else (email, company, password) is ignored: not editable here.

export type UpdatePortalMeInput = z.infer<typeof updatePortalMeSchema>;

const messageBody = z
  .string({ message: "Enter a message" })
  .trim()
  .min(1, "Enter a message")
  .max(5000, "At most 5000 characters");

export const createTicketSchema = z.object({
  subject: z.string({ message: "Enter a subject" }).trim().min(1, "Enter a subject").max(150, "At most 150 characters"),
  message: messageBody,
});

export const ticketMessageSchema = z.object({ body: messageBody });

export const supportTicketsQuerySchema = pageQuery.extend({
  status: ticketStatusQuery,
  companyId: z.preprocess(blankToUndefined, z.coerce.number().int().positive().optional()),
  search: z.preprocess(blankToUndefined, z.string().trim().optional()),
  from: queryDateFrom,
  to: queryDateTo,
  sort: z.enum(["lastMessageAt", "createdAt"]).default("lastMessageAt"),
  direction: z.enum(["asc", "desc"]).optional(),
});
