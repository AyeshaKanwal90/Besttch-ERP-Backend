import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { CURRENCY_SYMBOLS, CurrencyCode, isCurrencyCode } from "../constants/currencies";
import { ActorRef, audit, changedFields } from "./audit.service";

type Db = Prisma.TransactionClient | typeof prisma;

const BUSINESS_KEY = "business";
const SYSTEM_KEY = "system";

export interface BusinessSettings {
  /** New invoices take this currency; each invoice keeps its own. */
  currency: CurrencyCode;
  currencySymbol: string;
  /** Percent, e.g. 8.25. */
  taxRate: number;
  paymentTermsDays: number;
  companyName: string;
  companyAddress: string;
  companyEmail: string;
  companyPhone: string;
  /** Invoice numbers are `<prefix>-YYYY-0001`. */
  invoicePrefix: string;
  /** reorderLevel for products created without one. */
  lowStockDefault: number;
  /** Set by the logo endpoints only. */
  logoUrl: string | null;
}

export type BusinessSettingsInput = Partial<Omit<BusinessSettings, "currencySymbol" | "logoUrl">>;

export type StoredBusiness = Omit<BusinessSettings, "currencySymbol">;

export const BUSINESS_DEFAULTS: BusinessSettings = {
  currency: "USD",
  currencySymbol: "$",
  taxRate: 0,
  paymentTermsDays: 30,
  companyName: "BestTech Solutions LLC",
  companyAddress: "",
  companyEmail: "",
  companyPhone: "",
  invoicePrefix: "INV",
  lowStockDefault: 5,
  logoUrl: null,
};

function record(stored: unknown): Record<string, unknown> {
  return stored && typeof stored === "object" && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
}

/** Stored values over the defaults; anything malformed falls back to its default. */
function withDefaults(stored: unknown): BusinessSettings {
  const value = record(stored);
  const num = (key: "taxRate" | "paymentTermsDays" | "lowStockDefault") =>
    typeof value[key] === "number" && Number.isFinite(value[key]) ? (value[key] as number) : BUSINESS_DEFAULTS[key];
  const text = (key: "companyName" | "companyAddress" | "companyEmail" | "companyPhone") =>
    typeof value[key] === "string" ? (value[key] as string) : BUSINESS_DEFAULTS[key];

  const currency = isCurrencyCode(value.currency) ? value.currency : BUSINESS_DEFAULTS.currency;
  const prefix =
    typeof value.invoicePrefix === "string" && /^[A-Z0-9]{2,10}$/.test(value.invoicePrefix)
      ? value.invoicePrefix
      : BUSINESS_DEFAULTS.invoicePrefix;

  return {
    currency,
    currencySymbol: CURRENCY_SYMBOLS[currency],
    taxRate: num("taxRate"),
    paymentTermsDays: num("paymentTermsDays"),
    companyName: text("companyName"),
    companyAddress: text("companyAddress"),
    companyEmail: text("companyEmail"),
    companyPhone: text("companyPhone"),
    invoicePrefix: prefix,
    lowStockDefault: num("lowStockDefault"),
    logoUrl: typeof value.logoUrl === "string" && value.logoUrl ? value.logoUrl : null,
  };
}

export async function getBusinessSettings(db: Db = prisma): Promise<BusinessSettings> {
  const row = await db.setting.findUnique({ where: { key: BUSINESS_KEY } });
  return withDefaults(row?.value);
}

export function storedBusiness(settings: BusinessSettings): StoredBusiness {
  const { currencySymbol: _symbol, ...rest } = settings;
  return rest;
}

/** Writes the whole business record (inside `tx`) and audits what changed. */
export async function saveBusinessSettings(
  tx: Db,
  current: BusinessSettings,
  next: StoredBusiness,
  userId: number,
  options: { action?: "settings.business_updated" | "settings.logo_changed"; actor?: ActorRef } = {}
): Promise<BusinessSettings> {
  const action = options.action ?? "settings.business_updated";
  const value = next as unknown as Prisma.InputJsonObject;
  await tx.setting.upsert({
    where: { key: BUSINESS_KEY },
    create: { key: BUSINESS_KEY, value, updatedById: userId },
    update: { value, updatedById: userId },
  });

  const changes = changedFields(
    storedBusiness(current) as unknown as Record<string, unknown>,
    next as unknown as Record<string, unknown>
  );
  if (changes) {
    const summary =
      action === "settings.logo_changed"
        ? next.logoUrl
          ? "Changed the company logo"
          : "Removed the company logo"
        : `Updated business settings: ${Object.keys(changes.after).join(", ")}`;
    await audit(tx, options.actor ?? userId, { action, entityType: "settings", entityId: BUSINESS_KEY, summary, meta: changes });
  }
  return withDefaults(next);
}

/** Partial update: fields left out keep their current value. */
export async function updateBusinessSettings(input: BusinessSettingsInput, userId: number): Promise<BusinessSettings> {
  return prisma.$transaction(async (tx) => {
    const current = await getBusinessSettings(tx);
    const defined = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    return saveBusinessSettings(tx, current, { ...storedBusiness(current), ...defined, logoUrl: current.logoUrl }, userId);
  });
}

// System settings (super admin only).

export interface SystemSettings {
  /** Overrides the sender name in MAIL_FROM; "" falls back to it. */
  mailFromName: string;
  /** Overrides the sender address in MAIL_FROM; "" falls back to it. */
  mailFromEmail: string;
  /** Overrides the support inbox; "" falls back to companyEmail, then SUPPORT_EMAIL. */
  supportEmail: string;
  portalInvitesEnabled: boolean;
  /** Read only, from the environment. */
  smtpConfigured: boolean;
  appUrl: string;
}

export type SystemSettingsInput = Partial<
  Pick<SystemSettings, "mailFromName" | "mailFromEmail" | "supportEmail" | "portalInvitesEnabled">
>;

type StoredSystem = Required<SystemSettingsInput>;

function systemWithDefaults(value: unknown): StoredSystem {
  const v = record(value);
  const text = (key: "mailFromName" | "mailFromEmail" | "supportEmail") => (typeof v[key] === "string" ? (v[key] as string) : "");
  return {
    mailFromName: text("mailFromName"),
    mailFromEmail: text("mailFromEmail"),
    supportEmail: text("supportEmail"),
    portalInvitesEnabled: typeof v.portalInvitesEnabled === "boolean" ? v.portalInvitesEnabled : true,
  };
}

function systemResponse(value: StoredSystem): SystemSettings {
  return { ...value, smtpConfigured: Boolean(env.smtp.host), appUrl: env.appUrl };
}

export async function getSystemSettings(db: Db = prisma): Promise<SystemSettings> {
  const row = await db.setting.findUnique({ where: { key: SYSTEM_KEY } });
  return systemResponse(systemWithDefaults(row?.value));
}

export async function updateSystemSettings(input: SystemSettingsInput, userId: number): Promise<SystemSettings> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.setting.findUnique({ where: { key: SYSTEM_KEY } });
    const current = systemWithDefaults(row?.value);
    const defined = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    const next: StoredSystem = { ...current, ...defined };

    await tx.setting.upsert({
      where: { key: SYSTEM_KEY },
      create: { key: SYSTEM_KEY, value: next, updatedById: userId },
      update: { value: next, updatedById: userId },
    });

    const changes = changedFields(current, next);
    if (changes) {
      await audit(tx, userId, {
        action: "settings.system_updated",
        entityType: "settings",
        entityId: SYSTEM_KEY,
        summary: `Updated system settings: ${Object.keys(changes.after).join(", ")}`,
        meta: changes,
      });
    }
    return systemResponse(next);
  });
}

/** "Name <a@b.c>" or "a@b.c". */
export function parseAddress(value: string): { name: string; address: string } {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value);
  return match ? { name: match[1].trim(), address: match[2].trim() } : { name: "", address: value.trim() };
}

/** The sender for outgoing mail: the system settings over MAIL_FROM. */
export async function mailSender(): Promise<{ name: string; address: string }> {
  const fallback = parseAddress(env.mailFrom);
  const system = await getSystemSettings();
  return {
    name: system.mailFromName.trim() || fallback.name,
    address: system.mailFromEmail.trim() || fallback.address,
  };
}
