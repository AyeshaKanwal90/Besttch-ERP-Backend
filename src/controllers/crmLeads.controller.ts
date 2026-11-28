import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import { deleteQuerySchema } from "../validators/crm.validator";
import {
  convertLeadSchema,
  createLeadSchema,
  listLeadsQuerySchema,
  publicLeadSchema,
  updateLeadSchema,
} from "../validators/crmLeads.validator";
import { assertCanDeletePermanently, assertCanListArchived, crmActor } from "../services/crmAccess";
import * as leadsService from "../services/crmLeads.service";
import { convertLead } from "../services/crmLeadConversion.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(listLeadsQuerySchema, req.query);
  const actor = await crmActor(req);
  assertCanListArchived(actor, query.archived, "crm.leads.manage");

  const { leads, meta } = await leadsService.listLeads(actor, { ...query, perPage: per_page });
  paginated(res, leads, meta);
});

export const getOne = asyncHandler(async (req: Request, res: Response) => {
  success(res, await leadsService.getLead(await crmActor(req), idParam(req)));
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createLeadSchema, req.body);
  success(res, await leadsService.createLead(input), "Lead created", 201);
});

/**
 * The public website form. Bots that fill in the hidden `website` field
 * get the same 201 as everyone else, but nothing is stored.
 */
export const createPublic = asyncHandler(async (req: Request, res: Response) => {
  const honeypot = req.body?.website;
  if (typeof honeypot === "string" ? honeypot.trim() !== "" : Boolean(honeypot)) {
    success(res, { id: null }, "Thanks, we'll be in touch soon", 201);
    return;
  }

  const input = parseOrThrow(publicLeadSchema, req.body);
  success(res, await leadsService.createPublicLead(input), "Thanks, we'll be in touch soon", 201);
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(updateLeadSchema, req.body);
  success(res, await leadsService.updateLead(await crmActor(req), idParam(req), input), "Lead updated");
});

export const convert = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(convertLeadSchema, req.body ?? {});
  success(res, await convertLead(await crmActor(req), idParam(req), input), "Lead converted");
});

export const remove = asyncHandler(async (req: Request, res: Response) => {
  const { permanent } = parseOrThrow(deleteQuerySchema, req.query);
  const actor = await crmActor(req);
  assertCanDeletePermanently(actor, permanent);

  await leadsService.deleteLead(actor, idParam(req), { permanent });
  success(res, null, permanent ? "Lead permanently deleted" : "Lead archived");
});

export const restore = asyncHandler(async (req: Request, res: Response) => {
  success(res, await leadsService.restoreLead(await crmActor(req), idParam(req)), "Lead restored");
});
