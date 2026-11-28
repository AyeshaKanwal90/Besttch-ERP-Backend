import { Router } from "express";
import * as dashboardController from "../controllers/dashboard.controller";
import { requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

/**
 * @openapi
 * /dashboard/stats:
 *   get:
 *     tags:
 *       - Dashboard
 *     summary: Get dashboard statistics
 *     description: >
 *       Returns dashboard statistics for authorised internal users. `crm`
 *       holds { openLeads, newLeadsThisWeek, openDealValue, tasksDueToday,
 *       overdueTasks }, scoped like the CRM lists (staff see their own
 *       records), or null for users without any CRM view permission.
 *     responses:
 *       200:
 *         description: Dashboard statistics retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               additionalProperties: true
 *       401:
 *         description: Authentication required
 *       403:
 *         description: Permission denied
 *       500:
 *         description: Internal server error
 */
router.get(
  "/stats",
  requireAuth,
  requirePermission("dashboard.view"),
  dashboardController.stats
);

export default router;
