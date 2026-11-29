import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { paginated, success } from "../utils/apiResponse";
import { idParam } from "../utils/params";
import { parseOrThrow } from "../validators/validate";
import {
  cancelInvoiceSchema,
  createInvoiceSchema,
  listInvoicesQuerySchema,
  markPaidSchema,
  paymentSchema,
  sendInvoiceSchema,
  updateInvoiceSchema,
} from "../validators/invoices.validator";
import * as invoicesService from "../services/invoices.service";
import * as paymentsService from "../services/payments.service";
import { buildInvoicePdf } from "../services/invoicePdf.service";
import { sendInvoice } from "../services/invoiceSend.service";
import { exportInvoicesCsv } from "../services/invoiceExport.service";

export const list = asyncHandler(async (req: Request, res: Response) => {
  const { per_page, ...query } = parseOrThrow(listInvoicesQuerySchema, req.query);
  const { invoices, meta } = await invoicesService.listInvoices({ ...query, perPage: per_page });
  paginated(res, invoices, meta);
});

export const getOne = asyncHandler(async (req: Request, res: Response) => {
  success(res, await invoicesService.getInvoice(idParam(req)));
});

export const create = asyncHandler(async (req: Request, res: Response) => {
  const input = parseOrThrow(createInvoiceSchema, req.body);
  success(res, await invoicesService.createInvoice(input, req.user!.id), "Invoice created", 201);
});

export const createFromOrder = asyncHandler(async (req: Request, res: Response) => {
  success(res, await invoicesService.createInvoiceFromOrder(idParam(req), req.user!.id), "Invoice created", 201);
});

export const update = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const input = parseOrThrow(updateInvoiceSchema, req.body);
  success(res, await invoicesService.updateInvoice(id, input), "Invoice updated");
});

export const issue = asyncHandler(async (req: Request, res: Response) => {
  success(res, await invoicesService.issueInvoice(idParam(req), req.user!.id), "Invoice issued");
});

export const remove = asyncHandler(async (req: Request, res: Response) => {
  await invoicesService.deleteInvoice(idParam(req));
  success(res, null, "Invoice deleted");
});

export const addPayment = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const input = parseOrThrow(paymentSchema, req.body);
  success(res, await paymentsService.recordPayment(id, input, req.user!.id), "Payment recorded", 201);
});

export const markPaid = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const input = parseOrThrow(markPaidSchema, req.body ?? {});
  success(res, await paymentsService.markPaid(id, input, req.user!.id), "Invoice marked as paid");
});

export const cancel = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const { reason } = parseOrThrow(cancelInvoiceSchema, req.body ?? {});
  success(res, await paymentsService.cancelInvoice(id, reason, req.user!.id), "Invoice cancelled");
});

export const pdf = asyncHandler(async (req: Request, res: Response) => {
  const { pdf: body, fileName } = await buildInvoicePdf(idParam(req));
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  res.setHeader("Content-Length", body.length);
  res.status(200).end(body);
});

export const send = asyncHandler(async (req: Request, res: Response) => {
  const id = idParam(req);
  const input = parseOrThrow(sendInvoiceSchema, req.body ?? {});
  success(res, await sendInvoice(id, input, req.user!.id), "Invoice sent");
});

export const exportCsv = asyncHandler(async (req: Request, res: Response) => {
  const { per_page: _perPage, page: _page, ...query } = parseOrThrow(listInvoicesQuerySchema, req.query);
  const { csv, fileName } = await exportInvoicesCsv(query);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  res.status(200).send(csv);
});
