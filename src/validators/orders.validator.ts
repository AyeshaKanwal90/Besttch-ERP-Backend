import { z } from "zod";
import { queryDateFrom, queryDateTo } from "./crm.validator";
import { listQueryBase, moneyField, optionalId, optionalText, requiredId } from "./erp.validator";

export const ORDER_STATUSES = ["draft", "confirmed", "fulfilled", "cancelled"] as const;

const orderLine = z.object({
  productId: requiredId("product"),
  quantity: z.coerce
    .number({ message: "Quantity must be a number" })
    .int("Quantity must be a whole number")
    .positive("Quantity must be at least 1")
    .max(100000, "Quantity is too large"),
  // Defaults to the product's unit price.
  unitPrice: moneyField("Unit price").optional(),
});

export const createOrderSchema = z.object({
  companyId: requiredId("company"),
  contactId: optionalId,
  notes: optionalText(10000),
  lines: z.array(orderLine).max(200, "At most 200 lines").default([]),
});

export const updateOrderSchema = z.object({
  companyId: requiredId("company").optional(),
  contactId: optionalId,
  notes: optionalText(10000),
  lines: z.array(orderLine).max(200, "At most 200 lines").optional(),
});

export const fulfilOrderSchema = z.object({
  warehouseId: optionalId,
});

export const cancelOrderSchema = z.object({
  reason: optionalText(2000),
});

export const listOrdersQuerySchema = listQueryBase.extend({
  status: z.enum(ORDER_STATUSES).optional(),
  from: queryDateFrom,
  to: queryDateTo,
  sort: z.enum(["createdAt", "orderNumber", "subtotal"]).default("createdAt"),
});

export type OrderLineInput = z.infer<typeof orderLine>;
