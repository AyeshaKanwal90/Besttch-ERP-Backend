import { z } from "zod";
import {
  booleanQuery,
  listQueryBase,
  optionalDate,
  optionalEmail,
  optionalId,
  optionalText,
  queryDateFrom,
  queryDateTo,
} from "./crm.validator";

export const LEAD_SOURCES = ["website", "referral", "phone", "email", "social", "other"] as const;
export const LEAD_STATUSES = ["new", "contacted", "qualified", "won", "lost"] as const;

export const createLeadSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(150),
  email: optionalEmail,
  phone: optionalText(30),
  companyName: optionalText(200),
  service: optionalText(150),
  message: optionalText(5000),
  source: z.enum(LEAD_SOURCES).optional(),
  status: z.enum(LEAD_STATUSES).optional(),
  assignedToId: optionalId,
  notes: optionalText(10000),
  lostReason: optionalText(2000),
});

export const updateLeadSchema = createLeadSchema.partial();

/** The website contact form. `website` is a honeypot real visitors never fill in. */
export const publicLeadSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(150),
  email: z.string().trim().min(1, "Email is required").email("Enter a valid email address").max(191),
  phone: optionalText(30),
  companyName: optionalText(200),
  service: optionalText(150),
  message: optionalText(5000),
});

export const listLeadsQuerySchema = listQueryBase.extend({
  status: z.enum(LEAD_STATUSES).optional(),
  source: z.enum(LEAD_SOURCES).optional(),
  assignedToId: z
    .union([z.literal("unassigned"), z.coerce.number().int().positive()])
    .optional(),
  from: queryDateFrom,
  to: queryDateTo,
  converted: booleanQuery,
  sort: z.enum(["createdAt", "name", "status"]).default("createdAt"),
});

export const convertLeadSchema = z.object({
  // Link an existing contact instead of creating one.
  contactId: z.coerce.number().int().positive().optional(),
  // Use an existing company.
  companyId: z.coerce.number().int().positive().optional(),
  // Defaults to true when the lead has a company name and no companyId is given.
  createCompany: z.boolean().optional(),
  createDeal: z.boolean().default(true),
  dealTitle: z.string().trim().min(1, "Deal title can't be blank").max(200).optional(),
  dealValue: z.coerce.number().finite().min(0, "Value cannot be negative").max(9999999999.99).optional(),
  expectedCloseDate: optionalDate,
});
