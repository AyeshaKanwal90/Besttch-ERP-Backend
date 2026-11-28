import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { ApiError } from "../utils/ApiError";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import { deleteQuerySchema } from "../validators/crm.validator";
import {
  boardQuerySchema,
  createDealSchema,
  listDealsQuerySchema,
  moveDealSchema,
  updateDealSchema,
} from "../validators/crmDeals.validator";
import { assertCanDeletePermanently, assertCanListArchived, crmActor } from "../services/crmAccess";
import * as dealsService from "../services/crmDeals.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(listDealsQuerySchema, req.query);
  const actor = await crmActor(req);
  assertCanListArchived(actor, query.archived, "crm.deals.manage");

  const { deals, meta } = await dealsService.listDeals(actor, { ...query, perPage: per_page });
  paginated(res, deals, meta);
});

export const board = asyncHandler(async (req: Request, res: Response) => {
  const query = parseOrThrow(boardQuerySchema, req.query);
  success(res, await dealsService.getBoard(await crmActor(req), query));
});

export const getOne = asyncHandler(async (req: Request, res: Response) => {
  success(res, await dealsService.getDeal(await crmActor(req), idParam(req)));
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createDealSchema, req.body);
  success(res, await dealsService.createDeal(input), "Deal created", 201);
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  if (req.body && typeof req.body === "object" && "stage" in req.body) {
    throw ApiError.unprocessable("Validation failed", { stage: ["Move the deal to change its stage"] });
  }
  const input = parseOrThrow(updateDealSchema, req.body);
  success(res, await dealsService.updateDeal(await crmActor(req), idParam(req), input), "Deal updated");
});

export const move = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(moveDealSchema, req.body);
  success(res, await dealsService.moveDeal(await crmActor(req), idParam(req), input), "Deal moved");
});

export const remove = asyncHandler(async (req: Request, res: Response) => {
  const { permanent } = parseOrThrow(deleteQuerySchema, req.query);
  const actor = await crmActor(req);
  assertCanDeletePermanently(actor, permanent);

  await dealsService.deleteDeal(actor, idParam(req), { permanent });
  success(res, null, permanent ? "Deal permanently deleted" : "Deal archived");
});

export const restore = asyncHandler(async (req: Request, res: Response) => {
  success(res, await dealsService.restoreDeal(await crmActor(req), idParam(req)), "Deal restored");
});
