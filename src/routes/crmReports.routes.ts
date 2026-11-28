import { Router } from "express";
import * as reportsController from "../controllers/crmReports.controller";
import { requireAnyPermission, requireAuth } from "../middleware/auth";

const router = Router();

/**
 * @openapi
 * /crm/reports/summary:
 *   get:
 *     tags:
 *       - CRM
 *     summary: CRM summary report
 *     description: >
 *       Leads by source and status, conversion, pipeline by stage and
 *       won/lost figures. `crm.reports.view` covers everything (`scope:
 *       "all"`); `crm.reports.view.team` only leads and deals assigned to
 *       the user (`scope: "mine"`). `from` / `to` filter on the lead's and
 *       deal's creation date. Every source, status and stage is listed,
 *       zeros included.
 *     parameters:
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *     responses:
 *       200:
 *         description: Summary retrieved
 *       403:
 *         description: Missing permission
 *       422:
 *         description: Invalid date
 */
router.get(
  "/summary",
  requireAuth,
  requireAnyPermission("crm.reports.view", "crm.reports.view.team"),
  reportsController.summary
);

export default router;
