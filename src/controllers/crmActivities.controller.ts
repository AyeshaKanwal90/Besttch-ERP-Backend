import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { parseOrThrow } from "../validators/validate";
import { createActivitySchema, listActivitiesQuerySchema } from "../validators/crmActivities.validator";
import { crmActor } from "../services/crmAccess";
import * as activitiesService from "../services/crmActivities.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(listActivitiesQuerySchema, req.query);
  const { activities, meta } = await activitiesService.listActivities(await crmActor(req), { ...query, perPage: per_page });
  paginated(res, activities, meta);
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createActivitySchema, req.body);
  success(res, await activitiesService.createActivity(await crmActor(req), input), "Activity logged", 201);
});
