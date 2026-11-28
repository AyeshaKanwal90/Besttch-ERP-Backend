import { z } from "zod";
import { listQueryBase, optionalEmail, optionalId, optionalText } from "./crm.validator";

export const createCompanySchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  industry: optionalText(100),
  email: optionalEmail,
  phone: optionalText(30),
  address: optionalText(2000),
  website: optionalText(255),
  notes: optionalText(10000),
  ownerId: optionalId,
});

export const updateCompanySchema = createCompanySchema.partial();

export const listCompaniesQuerySchema = listQueryBase.extend({
  industry: z.string().trim().optional(),
  ownerId: z.coerce.number().int().positive().optional(),
  sort: z.enum(["name", "createdAt"]).default("createdAt"),
});
