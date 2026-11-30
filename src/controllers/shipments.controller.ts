import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import {
  boardQuerySchema,
  createShipmentSchema,
  delaySchema,
  listShipmentsQuerySchema,
  moveShipmentSchema,
  noteSchema,
  updateShipmentSchema,
} from "../validators/shipments.validator";
import { crmActor } from "../services/crmAccess";
import * as shipmentsService from "../services/shipments.service";
import * as statusService from "../services/shipmentStatus.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(listShipmentsQuerySchema, req.query);
  const { shipments, meta } = await shipmentsService.listShipments(await crmActor(req), { ...query, perPage: per_page });
  paginated(res, shipments, meta);
});

export const carriers = asyncHandler(async (req: Request, res: Response) => {
  success(res, await shipmentsService.listCarriers(await crmActor(req)));
});

export const board = asyncHandler(async (req: Request, res: Response) => {
  const query = parseOrThrow(boardQuerySchema, req.query);
  success(res, await shipmentsService.getBoard(await crmActor(req), query));
});

export const getOne = asyncHandler(async (req: Request, res: Response) => {
  success(res, await shipmentsService.getShipment(await crmActor(req), idParam(req)));
});

export const timeline = asyncHandler(async (req: Request, res: Response) => {
  success(res, await shipmentsService.getTimeline(await crmActor(req), idParam(req)));
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createShipmentSchema, req.body);
  success(res, await shipmentsService.createShipment(input, req.user!.id), "Shipment created", 201);
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const input = parseOrThrow(updateShipmentSchema, req.body ?? {});
  success(res, await shipmentsService.updateShipment(await crmActor(req), id, input), "Shipment updated");
});

export const move = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const input = parseOrThrow(moveShipmentSchema, req.body ?? {});
  success(res, await statusService.moveShipment(await crmActor(req), id, input), `Shipment marked ${input.status}`);
});

export const delay = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const input = parseOrThrow(delaySchema, req.body ?? {});
  const message = input.isDelayed ? "Shipment flagged as delayed" : "Delay cleared";
  success(res, await statusService.setDelay(await crmActor(req), id, input), message);
});

export const addNote = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const { note } = parseOrThrow(noteSchema, req.body ?? {});
  success(res, await statusService.addNote(await crmActor(req), id, note), "Note added", 201);
});

export const remove = asyncHandler(async (req: Request, res: Response) => {
  await shipmentsService.deleteShipment(await crmActor(req), idParam(req));
  success(res, null, "Shipment deleted");
});
