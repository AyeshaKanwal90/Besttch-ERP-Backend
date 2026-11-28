import { z } from "zod";
import {
  dateOnlyField,
  dateTimeField,
  listQueryBase,
  MAX_MONEY,
  moneyField,
  optionalId,
  optionalText,
  queryDateOnly,
  requiredId,
} from "./erp.validator";

export const INVOICE_STATUSES = ["draft", "sent", "paid", "overdue", "cancelled"] as const;
export const PAYMENT_METHODS = ["cash", "bank_transfer", "card", "check", "other"] as const;

const invoiceLine = z.object({
  productId: optionalId,
  // Defaults to the product name.
  description: optionalText(500),
  quantity: z.coerce
    .number({ message: "Quantity must be a number" })
    .finite("Quantity must be a number")
    .positive("Quantity must be more than 0")
    .max(99999999.99, "Quantity is too large")
    .multipleOf(0.01, "Quantity can have at most 2 decimals"),
  // Defaults to the product price.
  unitPrice: moneyField("Unit price").optional(),
});

const taxRate = z.coerce
  .number({ message: "Tax rate must be a number" })
  .finite("Tax rate must be a number")
  .min(0, "Tax rate must be between 0 and 100")
  .max(100, "Tax rate must be between 0 and 100")
  .multipleOf(0.01, "Use at most 2 decimals");

export const createInvoiceSchema = z.object({
  companyId: requiredId("company"),
  contactId: optionalId,
  orderId: optionalId,
  issueDate: dateOnlyField.optional(),
  dueDate: dateOnlyField.optional(),
  taxRate: taxRate.optional(),
  notes: optionalText(10000),
  lines: z.array(invoiceLine).max(200, "At most 200 lines").default([]),
});

export const updateInvoiceSchema = z.object({
  companyId: requiredId("company").optional(),
  contactId: optionalId,
  orderId: optionalId,
  issueDate: dateOnlyField.optional(),
  dueDate: dateOnlyField.optional(),
  taxRate: taxRate.optional(),
  notes: optionalText(10000),
  lines: z.array(invoiceLine).max(200, "At most 200 lines").optional(),
});

export const sendInvoiceSchema = z.object({
  to: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().email("Enter a valid email address").max(191).optional()
  ),
  message: optionalText(5000),
});

export const paymentSchema = z.object({
  amount: moneyField("Amount", { positive: true }),
  method: z.enum(PAYMENT_METHODS, { message: "Choose a payment method" }),
  paidAt: dateTimeField.optional(),
  reference: optionalText(100),
  notes: optionalText(5000),
});

export const markPaidSchema = z.object({
  method: z.enum(PAYMENT_METHODS, { message: "Choose a payment method" }).default("bank_transfer"),
  paidAt: dateTimeField.optional(),
  reference: optionalText(100),
});

export const cancelInvoiceSchema = z.object({
  reason: optionalText(2000),
});

export const listInvoicesQuerySchema = listQueryBase.extend({
  status: z.enum(INVOICE_STATUSES).optional(),
  orderId: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().positive().optional()
  ),
  from: queryDateOnly,
  to: queryDateOnly,
  sort: z.enum(["issueDate", "dueDate", "total", "number", "createdAt"]).default("createdAt"),
});

export type InvoiceLineInput = z.infer<typeof invoiceLine>;
export { MAX_MONEY };
