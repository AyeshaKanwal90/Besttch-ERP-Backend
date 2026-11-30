import { z } from "zod";
import { booleanQuery, queryDateFrom, queryDateTo } from "./crm.validator";
import { dateOnlyField, listQueryBase, optionalId, optionalText, requiredId } from "./erp.validator";

export const SHIPMENT_STATUSES = ["pending", "packed", "shipped", "delivered"] as const;

const blankToNull = (value: unknown) => (typeof value === "string" && value.trim() === "" ? null : value);
const blankToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

/** "YYYY-MM-DD", or null / "" to clear. */
const optionalDateOnly = z.preprocess(blankToNull, dateOnlyField.nullable()).optional();

const carrier = optionalText(100);
const trackingNumber = optionalText(100);

export const createShipmentSchema = z.object({
  orderId: requiredId("order"),
  carrier,
  trackingNumber,
  assignedToId: optionalId,
  expectedDeliveryAt: optionalDateOnly,
  warehouseId: optionalId,
  notes: optionalText(10000),
});

export const updateShipmentSchema = z.object({
  carrier,
  trackingNumber,
  assignedToId: optionalId,
  expectedDeliveryAt: optionalDateOnly,
  notes: optionalText(10000),
});

export const moveShipmentSchema = z.object({
  status: z.enum(SHIPMENT_STATUSES, { message: "Choose pending, packed, shipped or delivered" }),
  note: optionalText(2000),
  carrier,
  trackingNumber,
});

export const delaySchema = z.object({
  isDelayed: z.boolean({ message: "isDelayed must be true or false" }),
  reason: optionalText(2000),
  expectedDeliveryAt: optionalDateOnly,
});

export const noteSchema = z.object({
  note: z.string({ message: "Enter a note" }).trim().min(1, "Enter a note").max(5000, "At most 5000 characters"),
});

/** A user id, or "unassigned". */
const assigneeQuery = z.preprocess(
  blankToUndefined,
  z.union([z.literal("unassigned"), z.coerce.number().int().positive()]).optional()
);

const textQuery = z.preprocess(blankToUndefined, z.string().trim().optional());

export const listShipmentsQuerySchema = listQueryBase.extend({
  status: z.enum(SHIPMENT_STATUSES).optional(),
  carrier: textQuery,
  assignedToId: assigneeQuery,
  orderId: z.preprocess(blankToUndefined, z.coerce.number().int().positive().optional()),
  delayed: booleanQuery,
  from: queryDateFrom,
  to: queryDateTo,
  sort: z.enum(["createdAt", "expectedDeliveryAt", "shipmentNumber", "status"]).default("createdAt"),
});

export const boardQuerySchema = z.object({
  search: textQuery,
  assignedToId: assigneeQuery,
  carrier: textQuery,
  deliveredDays: z.coerce.number().int().min(1).max(365).default(14),
});

export const reportQuerySchema = z.object({
  from: queryDateFrom,
  to: queryDateTo,
  carrier: textQuery,
});

export const historyQuerySchema = z.object({
  from: queryDateFrom,
  to: queryDateTo,
  status: z.enum(SHIPMENT_STATUSES).optional(),
  page: z.coerce.number().int().min(1).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(15),
});
