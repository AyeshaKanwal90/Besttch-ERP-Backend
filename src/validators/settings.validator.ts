import { z } from "zod";
import { CURRENCIES } from "../constants/currencies";

const text = (max: number) => z.string().trim().max(max, `At most ${max} characters`);
const optionalEmail = z.union([z.literal(""), z.string().trim().email("Enter a valid email address").max(191)]);

export const updateBusinessSettingsSchema = z.object({
  currency: z.enum(CURRENCIES, { errorMap: () => ({ message: `Currency must be one of ${CURRENCIES.join(", ")}` }) }).optional(),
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
  companyEmail: optionalEmail.optional(),
  companyPhone: text(30).optional(),
  invoicePrefix: z
    .string({ message: "Invoice prefix must be text" })
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,10}$/, "Use 2 to 10 letters or digits")
    .optional(),
  lowStockDefault: z.coerce
    .number({ message: "Low-stock default must be a number" })
    .int("Low-stock default must be a whole number")
    .min(0, "Low-stock default must be between 0 and 100000")
    .max(100000, "Low-stock default must be between 0 and 100000")
    .optional(),
  // currencySymbol and logoUrl are read only: ignored when sent.
});

export const updateSystemSettingsSchema = z.object({
  mailFromName: text(100).optional(),
  mailFromEmail: optionalEmail.optional(),
  supportEmail: optionalEmail.optional(),
  portalInvitesEnabled: z.boolean({ message: "portalInvitesEnabled must be true or false" }).optional(),
});

export const testEmailSchema = z.object({
  to: z.string({ message: "Enter an email address" }).trim().email("Enter a valid email address").max(191),
});
