import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";

type Db = Prisma.TransactionClient | typeof prisma;

const BUSINESS_KEY = "business";

export interface BusinessSettings {
  currency: "USD";
  /** Percent, e.g. 8.25. */
  taxRate: number;
  paymentTermsDays: number;
  companyName: string;
  companyAddress: string;
  companyEmail: string;
  companyPhone: string;
}

export type BusinessSettingsInput = Partial<Omit<BusinessSettings, "currency">>;

export const BUSINESS_DEFAULTS: BusinessSettings = {
  currency: "USD",
  taxRate: 0,
  paymentTermsDays: 30,
  companyName: "BestTech Solutions LLC",
  companyAddress: "",
  companyEmail: "",
  companyPhone: "",
};

/** Stored values over the defaults; anything malformed falls back to its default. */
function withDefaults(stored: unknown): BusinessSettings {
  const value = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : {};
  const num = (key: "taxRate" | "paymentTermsDays") =>
    typeof value[key] === "number" && Number.isFinite(value[key]) ? (value[key] as number) : BUSINESS_DEFAULTS[key];
  const text = (key: "companyName" | "companyAddress" | "companyEmail" | "companyPhone") =>
    typeof value[key] === "string" ? (value[key] as string) : BUSINESS_DEFAULTS[key];

  return {
    currency: "USD",
    taxRate: num("taxRate"),
    paymentTermsDays: num("paymentTermsDays"),
    companyName: text("companyName"),
    companyAddress: text("companyAddress"),
    companyEmail: text("companyEmail"),
    companyPhone: text("companyPhone"),
  };
}

export async function getBusinessSettings(db: Db = prisma): Promise<BusinessSettings> {
  const row = await db.setting.findUnique({ where: { key: BUSINESS_KEY } });
  return withDefaults(row?.value);
}

/** Partial update: fields left out keep their current value. */
export async function updateBusinessSettings(input: BusinessSettingsInput, userId: number): Promise<BusinessSettings> {
  const current = await getBusinessSettings();
  const { currency: _currency, ...stored } = { ...current, ...input };

  await prisma.setting.upsert({
    where: { key: BUSINESS_KEY },
    create: { key: BUSINESS_KEY, value: stored, updatedById: userId },
    update: { value: stored, updatedById: userId },
  });

  return { ...stored, currency: "USD" };
}
