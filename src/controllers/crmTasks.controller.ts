import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import { deleteQuerySchema } from "../validators/crm.validator";
import { createTaskSchema, listTasksQuerySchema, updateTaskSchema } from "../validators/crmTasks.validator";
import { assertCanDeletePermanently, assertCanListArchived, crmActor } from "../services/crmAccess";
import * as tasksService from "../services/crmTasks.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(listTasksQuerySchema, req.query);
  const actor = await crmActor(req);
  assertCanListArchived(actor, query.archived, "crm.tasks.manage");

  const { tasks, meta } = await tasksService.listTasks(actor, { ...query, perPage: per_page });
  paginated(res, tasks, meta);
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createTaskSchema, req.body);
  success(res, await tasksService.createTask(await crmActor(req), input), "Task created", 201);
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(updateTaskSchema, req.body);
  success(res, await tasksService.updateTask(await crmActor(req), idParam(req), input), "Task updated");
});

export const remove = asyncHandler(async (req: Request, res: Response) => {
  const { permanent } = parseOrThrow(deleteQuerySchema, req.query);
  const actor = await crmActor(req);
  assertCanDeletePermanently(actor, permanent);

  await tasksService.deleteTask(actor, idParam(req), { permanent });
  success(res, null, permanent ? "Task permanently deleted" : "Task archived");
});

export const restore = asyncHandler(async (req: Request, res: Response) => {
  success(res, await tasksService.restoreTask(await crmActor(req), idParam(req)), "Task restored");
});
