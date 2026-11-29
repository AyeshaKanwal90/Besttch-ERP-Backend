import { Router } from "express";
import * as accountsController from "../controllers/accounts.controller";
import { requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

/**
 * @openapi
 * /accounts/overview:
 *   get:
 *     tags:
 *       - Accounts
 *     summary: Accounts overview
 *     description: >
 *       Requires `accounts.view`. `from` / `to` (inclusive) window the
 *       invoice totals by issue date and payments by paidAt. Returns
 *       { currency, totals: { invoiced, paid, outstanding, overdue,
 *       draftCount, openCount, overdueCount }, overdueInvoices (all overdue,
 *       oldest due first, max 50), balances (per company, outstanding desc),
 *       paymentsByMonth (last 12 months including this one, or the window's
 *       months; zeros included) }.
 *     parameters:
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *     responses:
 *       200:
 *         description: Overview
 *       403:
 *         description: Missing permission
 */
router.get("/overview", requireAuth, requirePermission("accounts.view"), accountsController.overview);

/**
 * @openapi
 * /accounts/companies/{id}:
 *   get:
 *     tags:
 *       - Accounts
 *     summary: One company's account
 *     description: >
 *       Requires `accounts.view`. { company, invoiced, paid, outstanding,
 *       overdue, invoiceCount, orderCount }.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Account
 *       404:
 *         description: Company not found
 */
router.get("/companies/:id", requireAuth, requirePermission("accounts.view"), accountsController.company);

export default router;
