import { Request, Response } from "express";

import { asyncHandler } from "../utils/asyncHandler";
import { idParam } from "../utils/params";
import { ApiError } from "../utils/ApiError";

import { paginated, success } from "../utils/apiResponse";

import {
  createItemSchema,
  itemStatusChangeSchema,
  listItemsQuerySchema,
  updateItemSchema,
} from "../validators/items.validator";

import { parseOrThrow } from "../validators/validate";
import * as itemsService from "../services/items.service";
import { hasPermission } from "../services/permissions.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const query = parseOrThrow(listItemsQuerySchema, req.query);

  const { items, meta } = await itemsService.listItems({
    search: query.search,
    status: query.status,
    productId: query.productId,
    warehouseId: query.warehouseId,
    categoryId: query.categoryId,
    lowStock: query.lowStock,
    page: query.page,
    perPage: query.per_page,
  });

  paginated(res, items, meta);
});

function actingUser(req: Request) {
  if (!req.user) throw ApiError.unauthorized();
  return req.user;
}

/**
 * Users without the matching *_direct permission (staff by default) don't
 * change stock: their request becomes a pending stock adjustment, answered
 * with 202 and { pending: true, adjustment }.
 */
async function canChangeDirectly(req: Request, permission: "items.create_direct" | "items.change_status_direct") {
  const user = actingUser(req);
  if (await hasPermission(user.roleName, permission)) return true;

  if (!(await hasPermission(user.roleName, "stock_adjustments.submit"))) {
    throw ApiError.forbidden("You can't request stock changes");
  }
  return false;
}

function sentForApproval(res: Response, adjustment: unknown) {
  success(res, { pending: true, adjustment }, "Sent for approval", 202);
}

export const create = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createItemSchema, req.body);
  const user = actingUser(req);

  if (!(await canChangeDirectly(req, "items.create_direct"))) {
    sentForApproval(res, await itemsService.requestReceive(input, user.id));
    return;
  }

  const item = await itemsService.createItem(input, {
    canCreateProducts: await hasPermission(user.roleName, "products.create"),
    userId: user.id,
  });

  success(res, item, "Item added successfully", 201);
});

export const getOne = asyncHandler(async (req: Request, res: Response) => {
  const item = await itemsService.getItemById(idParam(req));

  success(res, item);
});

export const getBySerial = asyncHandler(async (req: Request, res: Response) => {
  const item = await itemsService.getItemBySerial(req.params.serialNumber);

  success(res, item);
});

export const getByCode = asyncHandler(async (req: Request, res: Response) => {
  const item = await itemsService.getItemByCode(req.params.itemCode);

  success(res, item);
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(updateItemSchema, req.body);
  const user = actingUser(req);

  const item = await itemsService.updateItem(idParam(req), input, {
    canUpdatePrice: await hasPermission(user.roleName, "items.update_price"),
    userId: user.id,
  });

  success(res, item, "Item updated successfully");
});

function noteFrom(req: Request): string | null {
  return parseOrThrow(itemStatusChangeSchema, req.body ?? {}).note ?? null;
}

// Selling is a normal sale and stays direct for everyone with items.change_status.
export const sell = asyncHandler(async (req: Request, res: Response) => {
  const item = await itemsService.sellItem(idParam(req), actingUser(req).id, noteFrom(req));

  success(res, item, "Item sold successfully");
});

export const remove = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const note = noteFrom(req);
  if (!(await canChangeDirectly(req, "items.change_status_direct"))) {
    sentForApproval(res, await itemsService.requestStatusChange(id, "remove", actingUser(req).id, note));
    return;
  }

  success(res, await itemsService.removeItem(id, actingUser(req).id, note), "Item removed from inventory");
});

export const damage = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const note = noteFrom(req);
  if (!(await canChangeDirectly(req, "items.change_status_direct"))) {
    sentForApproval(res, await itemsService.requestStatusChange(id, "damage", actingUser(req).id, note));
    return;
  }

  success(res, await itemsService.damageItem(id, actingUser(req).id, note), "Item marked as damaged");
});

export const returnItem = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const note = noteFrom(req);
  if (!(await canChangeDirectly(req, "items.change_status_direct"))) {
    sentForApproval(res, await itemsService.requestStatusChange(id, "return", actingUser(req).id, note));
    return;
  }

  success(res, await itemsService.returnItem(id, actingUser(req).id, note), "Item returned to inventory");
});
