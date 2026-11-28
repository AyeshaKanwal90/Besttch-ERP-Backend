/**
 * Date-only values (invoice issue and due dates) are stored as Postgres
 * DATE and handled as Date objects at UTC midnight. "Today" is the
 * server's local calendar day, expressed the same way.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The server's local calendar date, at UTC midnight. */
export function todayDate(now = new Date()): Date {
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

/** Whole days from `from` to `to` (both date-only values). */
export function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / DAY_MS);
}

/** Parses "YYYY-MM-DD" into a date-only value, or null if it isn't a real date. */
export function parseDateOnly(value: string): Date | null {
  const match = DATE_ONLY.exec(value.trim());
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

/** "YYYY-MM-DD" of a date-only value. */
export function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}
