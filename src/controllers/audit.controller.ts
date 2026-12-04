import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { parseOrThrow } from "../validators/validate";
import { listAuditLogsQuerySchema } from "../validators/audit.validator";
import * as auditService from "../services/audit.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...filters } = parseOrThrow(listAuditLogsQuerySchema, req.query);
  const { logs, meta } = await auditService.listAuditLogs({ ...filters, perPage: per_page });
  paginated(res, logs, meta);
});

export const actions = asyncHandler(async (_req: Request, res: Response) => {
  success(res, await auditService.listAuditActions());
});
