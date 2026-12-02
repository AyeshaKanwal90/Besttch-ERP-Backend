import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import {
  portalInvoicesQuerySchema,
  portalOrdersQuerySchema,
  createTicketSchema,
  portalShipmentsQuerySchema,
  portalTicketsQuerySchema,
  ticketMessageSchema,
  updatePortalMeSchema,
} from "../validators/portal.validator";
import { portalCompanyId, portalContext } from "../middleware/portal";
import * as invoices from "../services/portalInvoices.service";
import * as orders from "../services/portalOrders.service";
import * as profile from "../services/portalProfile.service";
import * as tickets from "../services/portalTickets.service";
import { getPortalDashboard } from "../services/portalDashboard.service";

/**
 * Client portal handlers. The company always comes from the session
 * (portalCompanyId, set by requirePortalCompany), never from the request.
 */

export const listInvoices = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(portalInvoicesQuerySchema, req.query);
  const { invoices: rows, meta } = await invoices.listPortalInvoices(portalCompanyId(req), { ...query, perPage: per_page });
  paginated(res, rows, meta);
});

export const getInvoice = asyncHandler(async (req: Request, res: Response) => {
  success(res, await invoices.getPortalInvoice(portalCompanyId(req), idParam(req)));
});

export const invoicePdf = asyncHandler(async (req: Request, res: Response) => {
  const { pdf, fileName } = await invoices.getPortalInvoicePdf(portalCompanyId(req), idParam(req));
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  res.setHeader("Content-Length", pdf.length);
  res.status(200).end(pdf);
});

export const listOrders = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(portalOrdersQuerySchema, req.query);
  const { orders: rows, meta } = await orders.listPortalOrders(portalCompanyId(req), { ...query, perPage: per_page });
  paginated(res, rows, meta);
});

export const getOrder = asyncHandler(async (req: Request, res: Response) => {
  success(res, await orders.getPortalOrder(portalCompanyId(req), idParam(req)));
});

export const listShipments = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(portalShipmentsQuerySchema, req.query);
  const { shipments, meta } = await orders.listPortalShipments(portalCompanyId(req), { ...query, perPage: per_page });
  paginated(res, shipments, meta);
});

export const getShipment = asyncHandler(async (req: Request, res: Response) => {
  success(res, await orders.getPortalShipment(portalCompanyId(req), idParam(req)));
});

export const shipmentTimeline = asyncHandler(async (req: Request, res: Response) => {
  success(res, await orders.getPortalShipmentTimeline(portalCompanyId(req), idParam(req)));
});

export const me = asyncHandler(async (req: Request, res: Response) => {
  success(res, await profile.getPortalMe(req.user!.id, req.user!.roleName));
});

export const updateMe = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(updatePortalMeSchema, req.body ?? {});
  success(res, await profile.updatePortalMe(req.user!.id, req.user!.roleName, input), "Profile updated");
});

export const dashboard = asyncHandler(async (req: Request, res: Response) => {
  success(res, await getPortalDashboard(portalCompanyId(req), req.user!.roleName));
});

export const listTickets = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(portalTicketsQuerySchema, req.query);
  const { tickets: rows, meta } = await tickets.listPortalTickets(portalCompanyId(req), { ...query, perPage: per_page });
  paginated(res, rows, meta);
});

export const createTicket = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createTicketSchema, req.body ?? {});
  const { companyId, userId, contactId } = portalContext(req);
  success(res, await tickets.createPortalTicket(companyId, { userId, contactId }, input), "Request sent", 201);
});

export const getTicket = asyncHandler(async (req: Request, res: Response) => {
  success(res, await tickets.getPortalTicket(portalCompanyId(req), idParam(req)));
});

export const replyToTicket = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const { body } = parseOrThrow(ticketMessageSchema, req.body ?? {});
  success(res, await tickets.replyAsClient(portalCompanyId(req), id, req.user!.id, body), "Reply sent", 201);
});
