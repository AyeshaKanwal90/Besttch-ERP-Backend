import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import { portalInvoicesQuerySchema } from "../validators/portal.validator";
import { portalCompanyId } from "../middleware/portal";
import * as invoices from "../services/portalInvoices.service";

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
