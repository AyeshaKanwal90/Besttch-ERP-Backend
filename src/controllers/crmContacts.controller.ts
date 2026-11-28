import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import { deleteQuerySchema } from "../validators/crm.validator";
import {
  createContactSchema,
  listContactsQuerySchema,
  updateContactSchema,
} from "../validators/crmContacts.validator";
import { assertCanDeletePermanently, assertCanListArchived, crmActor } from "../services/crmAccess";
import * as contactsService from "../services/crmContacts.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(listContactsQuerySchema, req.query);
  const actor = await crmActor(req);
  assertCanListArchived(actor, query.archived, "crm.contacts.manage");

  const { contacts, meta } = await contactsService.listContacts(actor, { ...query, perPage: per_page });
  paginated(res, contacts, meta);
});

export const getOne = asyncHandler(async (req: Request, res: Response) => {
  success(res, await contactsService.getContact(await crmActor(req), idParam(req)));
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createContactSchema, req.body);
  success(res, await contactsService.createContact(input), "Contact created", 201);
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(updateContactSchema, req.body);
  success(res, await contactsService.updateContact(await crmActor(req), idParam(req), input), "Contact updated");
});

export const remove = asyncHandler(async (req: Request, res: Response) => {
  const { permanent } = parseOrThrow(deleteQuerySchema, req.query);
  const actor = await crmActor(req);
  assertCanDeletePermanently(actor, permanent);

  await contactsService.deleteContact(actor, idParam(req), { permanent });
  success(res, null, permanent ? "Contact permanently deleted" : "Contact archived");
});

export const restore = asyncHandler(async (req: Request, res: Response) => {
  success(res, await contactsService.restoreContact(await crmActor(req), idParam(req)), "Contact restored");
});
