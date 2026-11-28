import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import { deleteQuerySchema } from "../validators/crm.validator";
import {
  createCompanySchema,
  listCompaniesQuerySchema,
  updateCompanySchema,
} from "../validators/crmCompanies.validator";
import { assertCanDeletePermanently, assertCanListArchived, crmActor } from "../services/crmAccess";
import * as companiesService from "../services/crmCompanies.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(listCompaniesQuerySchema, req.query);
  const actor = await crmActor(req);
  assertCanListArchived(actor, query.archived, "crm.contacts.manage");

  const { companies, meta } = await companiesService.listCompanies(actor, { ...query, perPage: per_page });
  paginated(res, companies, meta);
});

export const getOne = asyncHandler(async (req: Request, res: Response) => {
  success(res, await companiesService.getCompany(await crmActor(req), idParam(req)));
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createCompanySchema, req.body);
  success(res, await companiesService.createCompany(input), "Company created", 201);
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(updateCompanySchema, req.body);
  success(res, await companiesService.updateCompany(await crmActor(req), idParam(req), input), "Company updated");
});

export const remove = asyncHandler(async (req: Request, res: Response) => {
  const { permanent } = parseOrThrow(deleteQuerySchema, req.query);
  const actor = await crmActor(req);
  assertCanDeletePermanently(actor, permanent);

  await companiesService.deleteCompany(actor, idParam(req), { permanent });
  success(res, null, permanent ? "Company permanently deleted" : "Company archived");
});

export const restore = asyncHandler(async (req: Request, res: Response) => {
  success(res, await companiesService.restoreCompany(await crmActor(req), idParam(req)), "Company restored");
});
