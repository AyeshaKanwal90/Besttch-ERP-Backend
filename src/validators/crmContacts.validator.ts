import { z } from "zod";
import { listQueryBase, optionalEmail, optionalId, optionalText } from "./crm.validator";

export const createContactSchema = z.object({
  firstName: z.string().trim().min(1, "First name is required").max(100),
  lastName: optionalText(100),
  email: optionalEmail,
  phone: optionalText(30),
  jobTitle: optionalText(150),
  companyId: optionalId,
  ownerId: optionalId,
  notes: optionalText(10000),
  // Portal login for the contact; must be a client-role user.
  userId: optionalId,
});

export const updateContactSchema = createContactSchema.partial();

export const listContactsQuerySchema = listQueryBase.extend({
  companyId: z.coerce.number().int().positive().optional(),
  ownerId: z.coerce.number().int().positive().optional(),
  sort: z.enum(["name", "createdAt"]).default("createdAt"),
});
