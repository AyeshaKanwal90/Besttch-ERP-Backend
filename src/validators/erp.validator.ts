import { z } from "zod";
import { parseDateOnly } from "../utils/dates";

/** Building blocks shared by the order, invoice and accounts validators. */

const blankToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const blankToNull = (value: unknown) => (typeof value === "string" && value.trim() === "" ? null : value);

export const MAX_MONEY = 9999999999.99;

/** A money amount: a number with at most 2 decimals. */
export function moneyField(label: string, options: { positive?: boolean } = {}) {
  const base = z.coerce
    .number({ message: `${label} must be a number` })
    .finite(`${label} must be a number`)
    .max(MAX_MONEY, `${label} is too large`)
    .multipleOf(0.01, `${label} can have at most 2 decimals`);
  return options.positive ? base.positive(`${label} must be more than 0`) : base.min(0, `${label} cannot be negative`);
}

export const requiredId = (label: string) =>
  z.coerce.number({ message: `Choose a ${label}` }).int().positive(`Choose a ${label}`);

export const optionalId = z.preprocess(blankToNull, z.coerce.number().int().positive().nullable()).optional();

export function optionalText(max: number) {
  return z.preprocess(blankToNull, z.string().trim().max(max, `At most ${max} characters`).nullable()).optional();
}

/** "YYYY-MM-DD" body field, as a date-only value. */
export const dateOnlyField = z
  .string({ message: "Enter a date as YYYY-MM-DD" })
  .transform((value, ctx) => {
    const date = parseDateOnly(value.slice(0, 10));
    if (!date || !/^\d{4}-\d{2}-\d{2}($|T)/.test(value.trim())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a date as YYYY-MM-DD" });
      return z.NEVER;
    }
    return date;
  });

/** Date-time body field (e.g. a payment's paidAt). A plain date means midday that day. */
export const dateTimeField = z.preprocess(
  (value) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? `${value.trim()}T12:00:00` : value),
  z.coerce.date({ message: "Enter a valid date" })
);

/** `from` / `to` query params on a date-only column: both ends inclusive. */
export const queryDateOnly = z.preprocess(
  blankToUndefined,
  z
    .string()
    .trim()
    .transform((value, ctx) => {
      const date = parseDateOnly(value.slice(0, 10));
      if (!date) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Enter a date as YYYY-MM-DD" });
        return z.NEVER;
      }
      return date;
    })
    .optional()
);

export const listQueryBase = z.object({
  search: z.preprocess(blankToUndefined, z.string().trim().optional()),
  page: z.coerce.number().int().min(1).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(15),
  direction: z.enum(["asc", "desc"]).optional(),
  companyId: z.preprocess(blankToUndefined, z.coerce.number().int().positive().optional()),
});
