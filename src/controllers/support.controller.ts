import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import { supportTicketsQuerySchema, ticketMessageSchema } from "../validators/portal.validator";
import * as supportService from "../services/supportTickets.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(supportTicketsQuerySchema, req.query);
  const { tickets, meta } = await supportService.listTickets({ ...query, perPage: per_page });
  paginated(res, tickets, meta);
});

export const getOne = asyncHandler(async (req: Request, res: Response) => {
  success(res, await supportService.getTicket(idParam(req)));
});

export const reply = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const { body } = parseOrThrow(ticketMessageSchema, req.body ?? {});
  success(res, await supportService.replyAsStaff(id, req.user!.id, body), "Reply sent", 201);
});

export const close = asyncHandler(async (req: Request, res: Response) => {
  success(res, await supportService.closeTicket(idParam(req), req.user!.id), "Request closed");
});

export const reopen = asyncHandler(async (req: Request, res: Response) => {
  success(res, await supportService.reopenTicket(idParam(req)), "Request reopened");
});
