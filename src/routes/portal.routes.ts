import { Router } from "express";
import * as portalController from "../controllers/portal.controller";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireClient, requirePortalCompany } from "../middleware/portal";

/**
 * The client portal. Every route needs a logged-in user with the `client`
 * role (anyone else: 403 "The client portal is for client accounts").
 * Apart from /portal/me, the client must also be linked to a company
 * through their CRM contact; otherwise 403 with errors.portal =
 * ["PORTAL_NOT_LINKED"]. Everything is scoped to that company: ids of
 * other companies' records, drafts and hidden records answer 404.
 */
const router = Router();

router.use(requireAuth, requireClient);

// ------------------------------------------------- linked clients only
router.use(requirePortalCompany);

/**
 * @openapi
 * /portal/invoices:
 *   get:
 *     tags:
 *       - Client portal
 *     summary: The company's invoices
 *     description: >
 *       Requires `invoices.view.own`. Issued invoices only (drafts are never
 *       shown), newest issue date first, as PortalInvoice { id, number,
 *       status, issueDate, dueDate, total, amountPaid, amountDue,
 *       daysOverdue, currency, order: {id, orderNumber}|null }.
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [sent, overdue, paid, cancelled] } }
 *       - { in: query, name: from, schema: { type: string, format: date }, description: Issued on or after }
 *       - { in: query, name: to, schema: { type: string, format: date }, description: Issued on or before }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated invoices
 *       403:
 *         description: Not a client, not linked to a company, or missing permission
 */
router.get("/invoices", requirePermission("invoices.view.own"), portalController.listInvoices);

/**
 * @openapi
 * /portal/invoices/{id}:
 *   get:
 *     tags:
 *       - Client portal
 *     summary: One of the company's invoices
 *     description: >
 *       Requires `invoices.view.own`. PortalInvoice plus subtotal, taxRate,
 *       tax, notes, lines { description, quantity, unitPrice, lineTotal }
 *       and payments { amount, method, paidAt, reference }. 404 for drafts
 *       and other companies' invoices.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: The invoice
 *       404:
 *         description: Not found (or not the caller's)
 */
router.get("/invoices/:id", requirePermission("invoices.view.own"), portalController.getInvoice);

/**
 * @openapi
 * /portal/invoices/{id}/pdf:
 *   get:
 *     tags:
 *       - Client portal
 *     summary: Download one of the company's invoices as PDF
 *     description: >
 *       Requires `invoices.view.own` and `invoices.download.own` (revoke the
 *       latter on Roles & Permissions to hide downloads). Same PDF as the
 *       internal download; the file name is in Content-Disposition.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: The PDF
 *         content:
 *           application/pdf: {}
 *       404:
 *         description: Not found (or not the caller's)
 */
router.get("/invoices/:id/pdf", requirePermission("invoices.view.own", "invoices.download.own"), portalController.invoicePdf);

export default router;
