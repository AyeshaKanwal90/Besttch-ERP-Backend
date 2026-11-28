import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import {
  cancelOrderSchema,
  createOrderSchema,
  fulfilOrderSchema,
  listOrdersQuerySchema,
  updateOrderSchema,
} from "../validators/orders.validator";
import * as ordersService from "../services/orders.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(listOrdersQuerySchema, req.query);
  const { orders, meta } = await ordersService.listOrders({ ...query, perPage: per_page });
  paginated(res, orders, meta);
});

export const getOne = asyncHandler(async (req: Request, res: Response) => {
  success(res, await ordersService.getOrder(idParam(req)));
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createOrderSchema, req.body);
  success(res, await ordersService.createOrder(input, req.user!.id), "Order created", 201);
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const input = parseOrThrow(updateOrderSchema, req.body);
  success(res, await ordersService.updateOrder(id, input), "Order updated");
});

export const cancel = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const { reason } = parseOrThrow(cancelOrderSchema, req.body ?? {});
  success(res, await ordersService.cancelOrder(id, reason), "Order cancelled");
});

export const confirm = asyncHandler(async (req: Request, res: Response) => {
  success(res, await ordersService.confirmOrder(idParam(req)), "Order confirmed");
});

export const fulfil = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const { warehouseId } = parseOrThrow(fulfilOrderSchema, req.body ?? {});
  success(res, await ordersService.fulfilOrder(id, { warehouseId, userId: req.user!.id }), "Order fulfilled");
});
