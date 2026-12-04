import { z } from "zod";
import { ApiError } from "./ApiError";
import { parseDateOnly } from "./dates";

/**
 * Date ranges and time series for the reports.
 *
 * `from` / `to` are calendar days in the server's time zone, both ends
 * inclusive. Timestamps (createdAt, paidAt) are matched with
 * [start, end) in local time; date-only columns (invoice issueDate,
 * stored as UTC midnight) with [fromDate, toDate].
 */

export const GROUP_BYS = ["day", "week", "month"] as const;
export type GroupBy = (typeof GROUP_BYS)[number];

export interface ReportRange {
  from: string;
  to: string;
  groupBy: GroupBy;
  /** Local midnight at the start of `from`. */
  start: Date;
  /** Local midnight after `to` (exclusive). */
  end: Date;
  /** `from` / `to` as date-only values (UTC midnight). */
  fromDate: Date;
  toDate: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_YEARS = 3;

const blankToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

const dateParam = z.preprocess(
  blankToUndefined,
  z
    .string()
    .trim()
    .refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && parseDateOnly(value) !== null, "Enter a date as YYYY-MM-DD")
    .optional()
);

/** from / to / groupBy query params; extend it with each report's own filters. */
export const rangeQuerySchema = z.object({
  from: dateParam,
  to: dateParam,
  groupBy: z.preprocess(blankToUndefined, z.enum(GROUP_BYS, { message: "Choose day, week or month" }).optional()),
});

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" of a date-only value (UTC parts). */
const utcKey = (date: Date) => `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

/** The server's local calendar day of a timestamp, as a date-only value. */
export function localDay(date: Date): Date {
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
}

function addUtcYears(date: Date, years: number) {
  return new Date(Date.UTC(date.getUTCFullYear() + years, date.getUTCMonth(), date.getUTCDate()));
}

export function defaultGroupBy(fromDate: Date, toDate: Date): GroupBy {
  const days = Math.round((toDate.getTime() - fromDate.getTime()) / DAY_MS) + 1;
  if (days <= 31) return "day";
  if (days <= 183) return "week";
  return "month";
}

function invalid(field: string, message: string): never {
  throw ApiError.unprocessable("Validation failed", { [field]: [message] });
}

/**
 * Resolves the query into a range. Default: the last 30 days ending today.
 * 422 when from is after to or the range is longer than 3 years.
 */
export function resolveRange(query: { from?: string; to?: string; groupBy?: GroupBy }, now = new Date()): ReportRange {
  const toDate = query.to ? parseDateOnly(query.to)! : localDay(now);
  const fromDate = query.from ? parseDateOnly(query.from)! : new Date(toDate.getTime() - 29 * DAY_MS);

  if (fromDate > toDate) invalid("from", "The start date must be on or before the end date");
  if (new Date(toDate.getTime() + DAY_MS) > addUtcYears(fromDate, MAX_YEARS)) {
    invalid("to", `The range can be at most ${MAX_YEARS} years`);
  }

  const local = (date: Date) => new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return {
    from: utcKey(fromDate),
    to: utcKey(toDate),
    groupBy: query.groupBy ?? defaultGroupBy(fromDate, toDate),
    start: local(fromDate),
    end: local(new Date(toDate.getTime() + DAY_MS)),
    fromDate,
    toDate,
  };
}

/** The period label of a date-only value: day "YYYY-MM-DD", week = its Monday, month "YYYY-MM". */
export function periodOfDay(day: Date, groupBy: GroupBy): string {
  if (groupBy === "month") return utcKey(day).slice(0, 7);
  if (groupBy === "week") return utcKey(new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY_MS));
  return utcKey(day);
}

/** The period label of a timestamp, by its local calendar day. */
export function periodOfTimestamp(at: Date, groupBy: GroupBy): string {
  return periodOfDay(localDay(at), groupBy);
}

/** Every period label in the range, in order. */
export function periodsOf(range: Pick<ReportRange, "fromDate" | "toDate" | "groupBy">): string[] {
  const periods: string[] = [];
  for (let day = range.fromDate.getTime(); day <= range.toDate.getTime(); day += DAY_MS) {
    const period = periodOfDay(new Date(day), range.groupBy);
    if (periods[periods.length - 1] !== period) periods.push(period);
  }
  return periods;
}

/**
 * An empty series covering every period of the range (zeros included),
 * keyed by period label for filling in.
 */
export function emptySeries<T extends Record<string, number>>(range: Pick<ReportRange, "fromDate" | "toDate" | "groupBy">, zero: T) {
  return new Map(periodsOf(range).map((period) => [period, { period, ...zero }]));
}

/** The range as an info line, e.g. "2026-11-01 to 2026-11-30 (by week)". */
export function describeRange(range: Pick<ReportRange, "from" | "to" | "groupBy">) {
  return `${range.from} to ${range.to} (by ${range.groupBy})`;
}
