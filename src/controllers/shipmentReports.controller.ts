import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { parseOrThrow } from "../validators/validate";
import { historyQuerySchema, reportQuerySchema } from "../validators/shipments.validator";
import { crmActor } from "../services/crmAccess";
import * as reportsService from "../services/shipmentReports.service";

export const summary = asyncHandler(async (req: Request, res: Response) => {
  const query = parseOrThrow(reportQuerySchema, req.query);
  success(res, await reportsService.getSummary(await crmActor(req), query));
});

export const history = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(historyQuerySchema, req.query);
  const { events, meta } = await reportsService.getHistory(await crmActor(req), { ...query, perPage: per_page });
  paginated(res, events, meta);
});
