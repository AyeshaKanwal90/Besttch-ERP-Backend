import { Router } from "express";
import * as reportsController from "../controllers/reports.controller";
import { requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

/**
 * @openapi
 * components:
 *   parameters:
 *     ReportFrom: { in: query, name: from, schema: { type: string, format: date }, description: "First day (inclusive). Default: 29 days before `to`." }
 *     ReportTo: { in: query, name: to, schema: { type: string, format: date }, description: "Last day (inclusive). Default: today." }
 *     ReportGroupBy: { in: query, name: groupBy, schema: { type: string, enum: [day, week, month] }, description: "Default: day up to 31 days, week up to 183, else month." }
 */

/**
 * @openapi
 * /reports/revenue:
 *   get:
 *     tags:
 *       - Reports
 *     summary: Revenue report
 *     description: >
 *       Requires `erp_reports.view`. Invoiced = issued invoices (not draft or
 *       cancelled) by issue date; paid = payments by paidAt. outstanding /
 *       overdue = amount still due on the invoices issued in the range.
 *       Series has every period, zeros included (week = Monday, month =
 *       YYYY-MM). 422 when from > to or the range is over 3 years.
 *     parameters:
 *       - $ref: '#/components/parameters/ReportFrom'
 *       - $ref: '#/components/parameters/ReportTo'
 *       - $ref: '#/components/parameters/ReportGroupBy'
 *       - { in: query, name: companyId, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: "{ range, currency, totals, series, byCompany, byMethod }"
 *       422:
 *         description: Invalid range
 */
router.get("/revenue", requireAuth, requirePermission("erp_reports.view"), reportsController.revenue);

/**
 * @openapi
 * /reports/orders:
 *   get:
 *     tags:
 *       - Reports
 *     summary: Orders report
 *     description: >
 *       Requires `erp_reports.view`. Orders by createdAt. count covers every
 *       order; value, averageValue, series value and topCompanies only
 *       confirmed and fulfilled orders. topProducts from confirmed and
 *       fulfilled order lines.
 *     parameters:
 *       - $ref: '#/components/parameters/ReportFrom'
 *       - $ref: '#/components/parameters/ReportTo'
 *       - $ref: '#/components/parameters/ReportGroupBy'
 *       - { in: query, name: companyId, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: "{ range, totals, series, topProducts, topCompanies }"
 */
router.get("/orders", requireAuth, requirePermission("erp_reports.view"), reportsController.orders);

/**
 * @openapi
 * /reports/stock:
 *   get:
 *     tags:
 *       - Reports
 *     summary: Stock report
 *     description: >
 *       Requires `inventory_reports.view`. valuation is the stock-valuation
 *       payload as of now; movements / series cover the range (transfers
 *       count only with a warehouseId: into it = in, out of it = out).
 *     parameters:
 *       - $ref: '#/components/parameters/ReportFrom'
 *       - $ref: '#/components/parameters/ReportTo'
 *       - $ref: '#/components/parameters/ReportGroupBy'
 *       - { in: query, name: warehouseId, schema: { type: integer } }
 *       - { in: query, name: categoryId, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: "{ range, valuation, movements, series, lowStockCount, outOfStockCount }"
 */
router.get("/stock", requireAuth, requirePermission("inventory_reports.view"), reportsController.stock);

export default router;
