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

/**
 * @openapi
 * /portal/me:
 *   get:
 *     tags:
 *       - Client portal
 *     summary: The client's account, contact, company and portal permissions
 *     description: >
 *       Any authenticated client, linked or not. Returns { user: { id,
 *       name, email, phone }, contact: { id, firstName, lastName, phone,
 *       jobTitle } | null, company: { id, name, email, phone, address,
 *       website } | null (null = not linked yet), permissions: { invoices,
 *       downloadInvoices, orders, shipments, support, account, profile } }.
 *     responses:
 *       200:
 *         description: The client's profile
 *       403:
 *         description: Not a client account
 *   patch:
 *     tags:
 *       - Client portal
 *     summary: Update the client's own profile
 *     description: >
 *       Requires `profile.update.own`. Name and phone of the account, and
 *       firstName, lastName, phone and jobTitle of the linked contact (422
 *       when contact fields are sent without a linked contact). Email,
 *       company and password can't be changed here (password: PUT
 *       /auth/me or the forgot-password flow). Returns the same shape as GET.
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string }
 *               phone: { type: string, nullable: true }
 *               contact:
 *                 type: object
 *                 properties:
 *                   firstName: { type: string }
 *                   lastName: { type: string, nullable: true }
 *                   phone: { type: string, nullable: true }
 *                   jobTitle: { type: string, nullable: true }
 *     responses:
 *       200:
 *         description: Profile updated
 *       422:
 *         description: Validation failed
 */
router.get("/me", portalController.me);
router.patch("/me", requirePermission("profile.update.own"), portalController.updateMe);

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

/**
 * @openapi
 * /portal/orders:
 *   get:
 *     tags:
 *       - Client portal
 *     summary: The company's order history
 *     description: >
 *       Requires `orders.view.own`. Draft orders are never shown. Newest
 *       first, as PortalOrder { id, orderNumber, status, subtotal,
 *       lineCount, createdAt, confirmedAt, fulfilledAt, cancelledAt,
 *       invoice: {id, number, status}|null (issued only), shipment:
 *       {id, shipmentNumber, status}|null }.
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [confirmed, fulfilled, cancelled] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated orders
 */
router.get("/orders", requirePermission("orders.view.own"), portalController.listOrders);

/**
 * @openapi
 * /portal/orders/{id}:
 *   get:
 *     tags:
 *       - Client portal
 *     summary: One of the company's orders
 *     description: >
 *       Requires `orders.view.own`. PortalOrder plus lines { product:
 *       {name, sku}, quantity, unitPrice, lineTotal }. 404 for drafts and
 *       other companies' orders.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: The order
 *       404:
 *         description: Not found (or not the caller's)
 */
router.get("/orders/:id", requirePermission("orders.view.own"), portalController.getOrder);

/**
 * @openapi
 * /portal/shipments:
 *   get:
 *     tags:
 *       - Client portal
 *     summary: The company's shipments
 *     description: >
 *       Requires `shipments.view.own`. Newest first, in the ClientShipment
 *       shape { id, shipmentNumber, status, carrier, trackingNumber,
 *       expectedDeliveryAt, shippedAt, deliveredAt, isDelayed, order:
 *       {orderNumber} }.
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [pending, packed, shipped, delivered] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated shipments
 */
router.get("/shipments", requirePermission("shipments.view.own"), portalController.listShipments);

/**
 * @openapi
 * /portal/shipments/{id}:
 *   get:
 *     tags:
 *       - Client portal
 *     summary: One of the company's shipments
 *     description: Requires `shipments.view.own`. ClientShipment; 404 for other companies' shipments.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: The shipment
 *       404:
 *         description: Not found (or not the caller's)
 */
router.get("/shipments/:id", requirePermission("shipments.view.own"), portalController.getShipment);

/**
 * @openapi
 * /portal/shipments/{id}/timeline:
 *   get:
 *     tags:
 *       - Client portal
 *     summary: A shipment's status history
 *     description: >
 *       Requires `shipments.view.own`. status_change, delay_flagged and
 *       delay_cleared events only, oldest first, as { type, fromStatus,
 *       toStatus, at, note: null } (no notes, no users).
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: The events
 *       404:
 *         description: Not found (or not the caller's)
 */
router.get("/shipments/:id/timeline", requirePermission("shipments.view.own"), portalController.shipmentTimeline);

export default router;
