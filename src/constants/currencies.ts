/** Currencies the business can invoice in (ISO 4217 codes). */
export const CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "AED", "PKR", "INR"] as const;

export type CurrencyCode = (typeof CURRENCIES)[number];

/** Display symbol, for the frontend's money formatting. */
export const CURRENCY_SYMBOLS: Record<CurrencyCode, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  CAD: "CA$",
  AUD: "A$",
  AED: "د.إ",
  PKR: "Rs",
  INR: "₹",
};

/**
 * Prefix used in PDFs and plain-text emails. The PDF fonts can't draw
 * every symbol (₹, د.إ), so those currencies are written with their code.
 */
export const CURRENCY_TEXT_PREFIX: Record<CurrencyCode, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  CAD: "CA$",
  AUD: "A$",
  AED: "AED ",
  PKR: "PKR ",
  INR: "INR ",
};

export function isCurrencyCode(value: unknown): value is CurrencyCode {
  return typeof value === "string" && (CURRENCIES as readonly string[]).includes(value);
}
