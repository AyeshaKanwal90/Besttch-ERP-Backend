import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { success } from "../utils/apiResponse";
import { parseOrThrow } from "../validators/validate";
import { reportSummaryQuerySchema } from "../validators/crmReports.validator";
import { crmActor } from "../services/crmAccess";
import { getSummary } from "../services/crmReports.service";

export const summary = asyncHandler(async (req: Request, res: Response) => {
  const query = parseOrThrow(reportSummaryQuerySchema, req.query);
  success(res, await getSummary(await crmActor(req), query));
});
