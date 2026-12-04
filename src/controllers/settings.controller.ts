import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { success } from "../utils/apiResponse";
import { ApiError } from "../utils/ApiError";
import { parseOrThrow } from "../validators/validate";
import {
  testEmailSchema,
  updateBusinessSettingsSchema,
  updateSystemSettingsSchema,
} from "../validators/settings.validator";
import * as settingsService from "../services/settings.service";
import * as logoService from "../services/settingsLogo.service";
import { sendMail } from "../services/mail.service";

export const getBusiness = asyncHandler(async (_req: Request, res: Response) => {
  success(res, await settingsService.getBusinessSettings());
});

export const updateBusiness = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(updateBusinessSettingsSchema, req.body);
  success(res, await settingsService.updateBusinessSettings(input, req.user!.id), "Business settings updated");
});

// The upload runs multer, so the request is passed on for the audit entry.
export const uploadLogo = asyncHandler(async (req: Request, res: Response) => {
  success(res, await logoService.setBusinessLogo(req.file, req.user!.id, req), "Logo updated");
});

export const removeLogo = asyncHandler(async (req: Request, res: Response) => {
  success(res, await logoService.removeBusinessLogo(req.user!.id, req), "Logo removed");
});

export const getSystem = asyncHandler(async (_req: Request, res: Response) => {
  success(res, await settingsService.getSystemSettings());
});

export const updateSystem = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(updateSystemSettingsSchema, req.body);
  success(res, await settingsService.updateSystemSettings(input, req.user!.id), "System settings updated");
});

export const testEmail = asyncHandler(async (req: Request, res: Response) => {
  const { to } = parseOrThrow(testEmailSchema, req.body ?? {});
  const { companyName } = await settingsService.getBusinessSettings();
  const { smtpConfigured } = await settingsService.getSystemSettings();
  try {
    await sendMail({
      to,
      subject: `Test email from ${companyName}`,
      text: [
        "This is a test email from the BestTech ERP system settings.",
        "",
        "If you can read it, outgoing mail is working.",
        "",
        companyName,
      ].join("\n"),
    });
  } catch (err) {
    throw new ApiError(502, `The test email could not be sent: ${err instanceof Error ? err.message : String(err)}`);
  }
  success(
    res,
    { to, smtpConfigured },
    smtpConfigured ? `Test email sent to ${to}` : "SMTP isn't configured: the test email was written to the server log"
  );
});
