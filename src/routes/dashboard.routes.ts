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
 *       `erp` holds { revenueThisMonth, revenueLastMonth, revenueTotal
 *       (payments by paidAt), totalOrders, openOrders, ordersThisMonth,
 *       outstandingInvoices, overdueInvoices, paidInvoices: { count, amount } }.
 *       Money figures are null unless the user has invoices.view or
 *       accounts.view; erp is null without any order or invoice permission.
 *       `logistics` holds { inTransit, deliveredThisMonth, delayed (flagged,
 *       not delivered), pending, packed, recentShipments (5 newest) }, scoped
 *       like the shipment lists (staff: assigned to them), or null without
 *       any shipments view permission. `support` holds { open, answered }
 *       support request counts, or null without support.view.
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

/**
 * @openapi
 * /dashboard/system:
 *   get:
 *     tags:
 *       - Dashboard
 *     summary: Super admin system dashboard
 *     description: >
 *       Requires `dashboard.system` (super admin only). usersByRole
 *       { role, total, active, inactive } (archived users left out);
 *       recentLogins (latest 15 attempts, successful or not) { user
 *       { id, name, email, role } | null, email, success, ip, at };
 *       failedLoginsLast24h; activity (latest 30) { type, at, user, summary,
 *       link } merged from invoice status changes, payments, orders created
 *       and confirmed, approved stock adjustments, shipment events, support
 *       messages, CRM activities and new users; counts { users, companies,
 *       products, orders, invoices, shipments, openTickets (not closed) }.
 *     responses:
 *       200:
 *         description: System dashboard
 *       403:
 *         description: Not a super admin
 */
router.get("/system", requireAuth, requirePermission("dashboard.system"), dashboardController.system);

export default router;
