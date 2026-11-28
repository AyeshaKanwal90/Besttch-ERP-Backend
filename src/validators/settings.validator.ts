import { z } from "zod";

const text = (max: number) => z.string().trim().max(max, `At most ${max} characters`);

export const updateBusinessSettingsSchema = z.object({
  // Read only: accepted when it says USD so forms can post every field.
  currency: z.literal("USD", { errorMap: () => ({ message: "Currency is always USD" }) }).optional(),
  taxRate: z.coerce
    .number({ message: "Tax rate must be a number" })
    .finite("Tax rate must be a number")
    .min(0, "Tax rate must be between 0 and 100")
    .max(100, "Tax rate must be between 0 and 100")
    .multipleOf(0.01, "Use at most 2 decimals")
    .optional(),
  paymentTermsDays: z.coerce
    .number({ message: "Payment terms must be a number of days" })
    .int("Payment terms must be a whole number of days")
    .min(0, "Payment terms must be between 0 and 365 days")
    .max(365, "Payment terms must be between 0 and 365 days")
    .optional(),
  companyName: text(200).min(1, "Company name is required").optional(),
  companyAddress: text(1000).optional(),
  companyEmail: z.union([z.literal(""), z.string().trim().email("Enter a valid email address").max(191)]).optional(),
  companyPhone: text(30).optional(),
});
