import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { success } from "../utils/apiResponse";
import { parseOrThrow } from "../validators/validate";
import { updateBusinessSettingsSchema } from "../validators/settings.validator";
import * as settingsService from "../services/settings.service";

export const getBusiness = asyncHandler(async (_req: Request, res: Response) => {
  success(res, await settingsService.getBusinessSettings());
});

export const updateBusiness = asyncHandler(async (req: Request, res: Response) => {
  const { currency: _currency, ...input } = parseOrThrow(updateBusinessSettingsSchema, req.body);
  success(res, await settingsService.updateBusinessSettings(input, req.user!.id), "Business settings updated");
});
