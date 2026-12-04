import { prisma } from "../config/prisma";
import { MAX_LOGO_BYTES } from "../middleware/upload";
import { ApiError } from "../utils/ApiError";
import { ActorRef } from "./audit.service";
import { getBusinessSettings, saveBusinessSettings, storedBusiness } from "./settings.service";
import { detectImageType, storage } from "./storage.service";

const LOGO_TYPES = ["png", "jpg", "webp"];

/**
 * The company logo, stored like product images. The new file is saved
 * before the settings change and the old one is deleted only after it,
 * so a failure never leaves the settings pointing at a missing file.
 */
export async function setBusinessLogo(file: Express.Multer.File | undefined, userId: number, actor?: ActorRef) {
  if (!file) {
    throw ApiError.unprocessable("Validation failed", { logo: ["Choose an image to upload"] });
  }
  if (file.size > MAX_LOGO_BYTES || file.buffer.length > MAX_LOGO_BYTES) {
    throw ApiError.unprocessable("Validation failed", { logo: ["Logo must be 1 MB or smaller"] });
  }
  const type = detectImageType(file.buffer);
  if (!type || !LOGO_TYPES.includes(type.extension)) {
    throw ApiError.unprocessable("Validation failed", { logo: ["The file isn't a valid PNG, JPEG or WebP image"] });
  }

  const logoUrl = await storage.save(file.buffer, { folder: "branding", ...type });
  let previous: string | null = null;
  try {
    const settings = await prisma.$transaction(async (tx) => {
      const current = await getBusinessSettings(tx);
      previous = current.logoUrl;
      return saveBusinessSettings(tx, current, { ...storedBusiness(current), logoUrl }, userId, {
        action: "settings.logo_changed",
        actor,
      });
    });
    if (previous && previous !== logoUrl) await storage.remove(previous).catch(() => undefined);
    return settings;
  } catch (err) {
    await storage.remove(logoUrl).catch(() => undefined);
    throw err;
  }
}

export async function removeBusinessLogo(userId: number, actor?: ActorRef) {
  let previous: string | null = null;
  const settings = await prisma.$transaction(async (tx) => {
    const current = await getBusinessSettings(tx);
    previous = current.logoUrl;
    return saveBusinessSettings(tx, current, { ...storedBusiness(current), logoUrl: null }, userId, {
      action: "settings.logo_changed",
      actor,
    });
  });
  if (previous) await storage.remove(previous).catch(() => undefined);
  return settings;
}

/** The logo's bytes for a PDF (PNG or JPEG only: PDFKit can't embed WebP), or null. */
export async function loadLogoForPdf(logoUrl: string | null): Promise<Buffer | null> {
  if (!logoUrl) return null;
  try {
    const data = await storage.read(logoUrl);
    const type = data ? detectImageType(data) : null;
    return data && type && (type.extension === "png" || type.extension === "jpg") ? data : null;
  } catch (err) {
    console.error("Failed to read the company logo:", err);
    return null;
  }
}
