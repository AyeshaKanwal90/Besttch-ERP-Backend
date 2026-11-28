import { z } from "zod";

/** Building blocks shared by the CRM validators. */

const blankToNull = (value: unknown) => (typeof value === "string" && value.trim() === "" ? null : value);

/** Optional free text; "" is stored as null. */
export function optionalText(max: number) {
  return z.preprocess(blankToNull, z.string().trim().max(max, `At most ${max} characters`).nullable()).optional();
}

export const optionalEmail = z
  .preprocess(blankToNull, z.string().trim().email("Enter a valid email address").max(191).nullable())
  .optional();

export const optionalId = z.coerce.number().int().positive().nullable().optional();

export const optionalDate = z.preprocess(blankToNull, z.coerce.date({ message: "Enter a valid date" }).nullable()).optional();

export const booleanQuery = z
  .enum(["true", "false"], { message: "Must be true or false" })
  .optional()
  .transform((value) => (value === undefined ? undefined : value === "true"));

export const listQueryBase = z.object({
  search: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(15),
  direction: z.enum(["asc", "desc"]).optional(),
  archived: booleanQuery.transform((value) => value === true),
});

export const deleteQuerySchema = z.object({
  permanent: booleanQuery.transform((value) => value === true),
});
