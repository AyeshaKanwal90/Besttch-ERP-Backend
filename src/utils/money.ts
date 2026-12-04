import { Prisma } from "@prisma/client";
import { CURRENCY_TEXT_PREFIX, isCurrencyCode } from "../constants/currencies";

/**
 * Money is stored as Decimal(12,2) and returned as a JSON number. All
 * arithmetic goes through Prisma.Decimal so there is no floating point
 * drift, and every rounding happens here: half-up to 2 decimals.
 */

export type MoneyInput = Prisma.Decimal | number | string;

export function roundMoney(value: MoneyInput): Prisma.Decimal {
  return new Prisma.Decimal(value).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/** A money value for a response body. */
export function money(value: MoneyInput | null | undefined): number {
  return value === null || value === undefined ? 0 : roundMoney(value).toNumber();
}

export function sumMoney(values: Array<MoneyInput | null | undefined>): Prisma.Decimal {
  return roundMoney(
    values.reduce<Prisma.Decimal>((sum, value) => sum.plus(value ?? 0), new Prisma.Decimal(0))
  );
}

/** quantity x unit price, rounded. */
export function lineTotal(quantity: MoneyInput, unitPrice: MoneyInput): Prisma.Decimal {
  return roundMoney(new Prisma.Decimal(quantity).times(unitPrice));
}

/** subtotal x rate%, rounded. */
export function taxAmount(subtotal: MoneyInput, ratePercent: MoneyInput): Prisma.Decimal {
  return roundMoney(new Prisma.Decimal(subtotal).times(ratePercent).dividedBy(100));
}

/** "$1,234.50" */
export function formatUsd(value: MoneyInput): string {
  const amount = money(value);
  const sign = amount < 0 ? "-" : "";
  const [whole, cents] = Math.abs(amount).toFixed(2).split(".");
  return `${sign}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${cents}`;
}

/** "€1,234.50", "PKR 1,234.50": the amount in the given currency (unknown codes are written with the code). */
export function formatMoney(value: MoneyInput, currency: string | null | undefined): string {
  if (!currency || currency === "USD") return formatUsd(value);
  const prefix = isCurrencyCode(currency) ? CURRENCY_TEXT_PREFIX[currency] : `${currency} `;
  const usd = formatUsd(value);
  const negative = usd.startsWith("-");
  return `${negative ? "-" : ""}${prefix}${usd.slice(negative ? 2 : 1)}`;
}
