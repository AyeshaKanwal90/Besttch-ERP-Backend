import { formatDateOnly, todayDate } from "../../utils/dates";
import { formatUsd } from "../../utils/money";

/**
 * What every export renders: an info block, optional totals and one or
 * more tables. The xlsx writer puts each table on its own sheet; the PDF
 * writer draws them one after another. Both take the same document, so
 * an export's Excel and PDF versions always hold the same data.
 */

export type ColumnType = "text" | "number" | "money" | "percent" | "date" | "datetime";

export interface ExportColumn {
  header: string;
  key: string;
  type?: ColumnType;
  /** Relative width (characters in Excel, a weight in the PDF). */
  width?: number;
  /** Only in the xlsx (e.g. raw JSON too long for a PDF line). */
  xlsxOnly?: boolean;
}

export type ExportRow = Record<string, unknown>;

export interface ExportTable {
  /** Sheet name and PDF section title. */
  name: string;
  columns: ExportColumn[];
  rows: ExportRow[];
}

export interface ExportTotal {
  label: string;
  value: unknown;
  type?: ColumnType;
}

export interface ExportDocument {
  /** File name stem, e.g. "revenue". */
  name: string;
  title: string;
  /** e.g. "2026-11-01 to 2026-11-30 (by week)"; left out for lists without a range. */
  range?: string;
  filters: { label: string; value: string }[];
  generatedAt: Date;
  generatedBy: string;
  currency: string;
  totals?: ExportTotal[];
  tables: ExportTable[];
  /** Wide lists print in landscape. */
  landscape?: boolean;
}

export const EXPORT_FORMATS = ["xlsx", "pdf"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const CONTENT_TYPES: Record<ExportFormat, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
};

/** `<name>-YYYY-MM-DD.<ext>`, dated with the server's local day. */
export function exportFileName(name: string, format: ExportFormat, now = new Date()) {
  return `${name}-${formatDateOnly(todayDate(now))}.${format}`;
}

/** Text a spreadsheet would run as a formula gets a leading quote. */
export function guardFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DD HH:mm" in the server's time zone. */
export function formatLocalDateTime(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function asDate(value: unknown): Date | null {
  if (value instanceof Date) return value;
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return new Date(value);
  return null;
}

/** A cell as display text (PDF, info lines). */
export function formatCell(value: unknown, type: ColumnType = "text", currency = "USD"): string {
  if (value === null || value === undefined || value === "") return "";
  if (type === "money") {
    const amount = Number(value);
    return currency === "USD" ? formatUsd(amount) : `${amount.toFixed(2)} ${currency}`;
  }
  if (type === "number") return Number(value).toLocaleString("en-US");
  if (type === "percent") return `${(Number(value) * 100).toFixed(1)}%`;
  if (type === "date" || type === "datetime") {
    const date = asDate(value);
    if (!date) return String(value);
    return type === "date" ? formatDateOnly(date) : formatLocalDateTime(date);
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

/** A cell as a native spreadsheet value: numbers, real dates, guarded text. */
export function sheetValue(value: unknown, type: ColumnType = "text"): string | number | Date | null {
  if (value === null || value === undefined || value === "") return null;
  if (type === "money" || type === "number" || type === "percent") {
    const number = Number(value);
    return Number.isFinite(number) ? number : guardFormula(String(value));
  }
  if (type === "date" || type === "datetime") {
    const date = asDate(value);
    if (!date) return guardFormula(String(value));
    // Excel has no time zones: write the server-local wall time.
    return type === "datetime" ? new Date(date.getTime() - date.getTimezoneOffset() * 60000) : date;
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return guardFormula(String(value));
}
