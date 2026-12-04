import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { success } from "../utils/apiResponse";
import { parseOrdersReportQuery, parseRevenueQuery, parseStockReportQuery } from "../validators/reports.validator";
import { getRevenueReport } from "../services/revenueReport.service";
import { getOrdersReport } from "../services/ordersReport.service";
import { getStockReport } from "../services/stockReport.service";

export const revenue = asyncHandler(async (req: Request, res: Response) => {
  const { range, filters } = parseRevenueQuery(req.query);
  success(res, await getRevenueReport(range, filters));
});

export const orders = asyncHandler(async (req: Request, res: Response) => {
  const { range, filters } = parseOrdersReportQuery(req.query);
  success(res, await getOrdersReport(range, filters));
});

export const stock = asyncHandler(async (req: Request, res: Response) => {
  const { range, filters } = parseStockReportQuery(req.query);
  success(res, await getStockReport(range, filters));
});
