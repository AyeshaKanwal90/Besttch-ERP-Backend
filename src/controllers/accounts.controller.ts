import { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../utils/asyncHandler";
import { success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { ApiError } from "../utils/ApiError";
import { parseOrThrow } from "../validators/validate";
import { queryDateOnly } from "../validators/erp.validator";
import * as accountsService from "../services/accounts.service";

const overviewQuerySchema = z.object({ from: queryDateOnly, to: queryDateOnly });

export const overview = asyncHandler(async (req: Request, res: Response) => {
  const window = parseOrThrow(overviewQuerySchema, req.query);
  if (window.from && window.to && window.to < window.from) {
    throw ApiError.unprocessable("Validation failed", { to: ["The end date can't be before the start date"] });
  }
  success(res, await accountsService.getOverview(window));
});

export const company = asyncHandler(async (req: Request, res: Response) => {
  success(res, await accountsService.getCompanyAccount(idParam(req)));
});
