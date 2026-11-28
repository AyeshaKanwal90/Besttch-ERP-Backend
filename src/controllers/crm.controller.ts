import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { success } from "../utils/apiResponse";
import { listAssignees } from "../services/crmAccess";

export const assignees = asyncHandler(async (_req: Request, res: Response) => {
  success(res, await listAssignees());
});
