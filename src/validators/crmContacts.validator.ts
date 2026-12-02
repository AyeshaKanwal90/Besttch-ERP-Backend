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

/** POST /crm/contacts/:id/portal-user: `{ userId }` or `{ invite: true, email?, name? }`. */
export const linkPortalUserSchema = z
  .object({
    userId: optionalId,
    invite: z.boolean({ message: "invite must be true or false" }).optional(),
    email: optionalEmail,
    name: optionalText(150),
  })
  .refine((body) => !!body.userId || body.invite === true, {
    message: "Choose a client user, or send an invitation",
    path: ["userId"],
  });
