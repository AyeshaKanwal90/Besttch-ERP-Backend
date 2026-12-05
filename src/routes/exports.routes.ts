import { Router } from "express";
import * as exportsController from "../controllers/exports.controller";
import { requireAuth } from "../middleware/auth";

const router = Router();

/**
 * @openapi
 * /exports/{name}:
 *   get:
 *     tags:
 *       - Reports
 *     summary: Download a report or list as Excel or PDF
 *     description: >
 *       name is one of revenue, orders-report, stock (the report's view
 *       permission + exports.financial), crm, shipments-report (report view
 *       or .team, scoped), invoices, orders (list view + exports.financial),
 *       inventory (products.view), shipments, leads, contacts (view or
 *       .assigned, scoped like the list), audit-logs (audit.view, super
 *       admin only; the xlsx adds a Meta JSON column). Takes the same
 *       filters as the matching endpoint. The file is named <name>-YYYY-MM-DD.xlsx|pdf.
 *       At most 10,000 rows.
 *     parameters:
 *       - { in: path, name: name, required: true, schema: { type: string } }
 *       - { in: query, name: format, required: true, schema: { type: string, enum: [xlsx, pdf] } }
 *     responses:
 *       200:
 *         description: The file
 *       403:
 *         description: Missing permission
 *       404:
 *         description: Unknown export
 *       422:
 *         description: Missing or invalid format, invalid filters, or too many rows
 */
router.get("/:name", requireAuth, exportsController.download);

export default router;
