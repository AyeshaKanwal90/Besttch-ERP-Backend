import { Router } from "express";
import * as invoicesController from "../controllers/invoices.controller";
import { requireAnyPermission, requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

const canView = requireAnyPermission("invoices.view", "invoices.view.limited");
const canManage = requirePermission("invoices.manage");

/**
 * @openapi
 * /invoices:
 *   get:
 *     tags:
 *       - Invoices
 *     summary: List invoices
 *     description: >
 *       Requires `invoices.view` or `invoices.view.limited`. A sent invoice
 *       past its due date is returned (and filtered) as `overdue`. Money is
 *       a number; issueDate/dueDate are ISO strings at UTC midnight.
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: Invoice number or company name }
 *       - { in: query, name: status, schema: { type: string, enum: [draft, sent, paid, overdue, cancelled] } }
 *       - { in: query, name: companyId, schema: { type: integer } }
 *       - { in: query, name: orderId, schema: { type: integer } }
 *       - { in: query, name: from, schema: { type: string, format: date }, description: Issued on or after }
 *       - { in: query, name: to, schema: { type: string, format: date }, description: Issued on or before }
 *       - { in: query, name: sort, schema: { type: string, enum: [issueDate, dueDate, total, number, createdAt] } }
 *       - { in: query, name: direction, schema: { type: string, enum: [asc, desc] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated invoices
 *   post:
 *     tags:
 *       - Invoices
 *     summary: Create a draft invoice
 *     description: >
 *       Requires `invoices.manage`. issueDate defaults to today, dueDate to
 *       issueDate + payment terms, taxRate to the business setting. A line's
 *       description defaults to the product name and unitPrice to its price.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [companyId]
 *             properties:
 *               companyId: { type: integer }
 *               contactId: { type: integer, nullable: true }
 *               orderId: { type: integer, nullable: true }
 *               issueDate: { type: string, format: date }
 *               dueDate: { type: string, format: date }
 *               taxRate: { type: number }
 *               notes: { type: string }
 *               lines:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [quantity]
 *                   properties:
 *                     productId: { type: integer, nullable: true }
 *                     description: { type: string }
 *                     quantity: { type: number }
 *                     unitPrice: { type: number }
 *     responses:
 *       201:
 *         description: Invoice created (InvoiceDetail)
 *       409:
 *         description: The order already has an invoice
 *       422:
 *         description: Validation failed
 */
router.get("/", requireAuth, canView, invoicesController.list);
router.post("/", requireAuth, canManage, invoicesController.create);

/**
 * @openapi
 * /invoices/export:
 *   get:
 *     tags:
 *       - Invoices
 *     summary: Export invoices as CSV
 *     description: >
 *       Same filters as the list. Needs `invoices.view` or
 *       `invoices.view.limited` plus `exports.financial` (staff don't have
 *       it by default). A `text/csv` attachment
 *       named invoices-YYYY-MM-DD.csv with number, company, status, issue
 *       date, due date, subtotal, tax, total, paid and due.
 *     parameters:
 *       - { in: query, name: search, schema: { type: string } }
 *       - { in: query, name: status, schema: { type: string, enum: [draft, sent, paid, overdue, cancelled] } }
 *       - { in: query, name: companyId, schema: { type: integer } }
 *       - { in: query, name: orderId, schema: { type: integer } }
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *       - { in: query, name: sort, schema: { type: string, enum: [issueDate, dueDate, total, number, createdAt] } }
 *       - { in: query, name: direction, schema: { type: string, enum: [asc, desc] } }
 *     responses:
 *       200:
 *         description: The CSV file
 *         content:
 *           text/csv: {}
 */
router.get("/export", requireAuth, canView, requirePermission("exports.financial"), invoicesController.exportCsv);

/**
 * @openapi
 * /invoices/{id}:
 *   get:
 *     tags:
 *       - Invoices
 *     summary: Get an invoice with lines, payments and history
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Invoice retrieved
 *       404:
 *         description: Not found
 *   patch:
 *     tags:
 *       - Invoices
 *     summary: Edit a draft invoice
 *     description: >
 *       Requires `invoices.manage`. Drafts only (else 422 "Only draft
 *       invoices can be edited"). `lines` replaces every line.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       description: Drafts only; any of these fields
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               companyId: { type: integer }
 *               contactId: { type: integer, nullable: true }
 *               orderId: { type: integer, nullable: true }
 *               issueDate: { type: string, format: date }
 *               dueDate: { type: string, format: date }
 *               taxRate: { type: number, example: 8.25 }
 *               notes: { type: string }
 *               lines:
 *                 type: array
 *                 description: Replaces every line when given
 *                 items:
 *                   type: object
 *                   required: [quantity]
 *                   properties:
 *                     productId: { type: integer, nullable: true }
 *                     description: { type: string, description: Defaults to the product name }
 *                     quantity: { type: number, example: 2 }
 *                     unitPrice: { type: number, description: Defaults to the product price }
 *     responses:
 *       200:
 *         description: Invoice updated
 *       422:
 *         description: Validation failed or not a draft
 *   delete:
 *     tags:
 *       - Invoices
 *     summary: Delete a draft invoice
 *     description: >
 *       Requires `invoices.delete` (super admin only). Issued invoices answer
 *       422; cancel them instead.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Invoice deleted (data null)
 *       422:
 *         description: Not a draft
 */
router.get("/:id", requireAuth, canView, invoicesController.getOne);
router.patch("/:id", requireAuth, canManage, invoicesController.update);
router.delete("/:id", requireAuth, requirePermission("invoices.delete"), invoicesController.remove);

/**
 * @openapi
 * /invoices/{id}/issue:
 *   post:
 *     tags:
 *       - Invoices
 *     summary: Issue a draft without emailing it
 *     description: >
 *       Requires `invoices.manage`. Draft -> sent: assigns the next
 *       INV-YYYY-NNNN number (YYYY = issue date year) and sets sentAt. An
 *       empty invoice or a total of 0 answers 422.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Invoice issued
 *       422:
 *         description: Not a draft, or nothing to bill
 */
router.post("/:id/issue", requireAuth, canManage, invoicesController.issue);

/**
 * @openapi
 * /invoices/{id}/pdf:
 *   get:
 *     tags:
 *       - Invoices
 *     summary: Download the invoice as a PDF
 *     description: >
 *       Requires `invoices.view` or `invoices.view.limited`. File name
 *       `<number>.pdf`, or `draft-<id>.pdf` for drafts, which carry a DRAFT
 *       watermark. Content-Disposition is exposed to the browser via CORS.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: The PDF
 *         content:
 *           application/pdf: {}
 *       404:
 *         description: Not found
 */
router.get("/:id/pdf", requireAuth, canView, invoicesController.pdf);

/**
 * @openapi
 * /invoices/{id}/send:
 *   post:
 *     tags:
 *       - Invoices
 *     summary: Email the invoice PDF
 *     description: >
 *       Requires `invoices.manage`. `to` defaults to the billing contact's
 *       email, then the company email (none: 422). A draft is issued first
 *       (number assigned). Sent / overdue invoices can be re-sent (history
 *       note "Re-sent to x"). Paid and cancelled invoices answer 422.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               to: { type: string, format: email }
 *               message: { type: string }
 *     responses:
 *       200:
 *         description: Invoice sent (InvoiceDetail)
 *       422:
 *         description: No recipient, nothing to bill, or wrong status
 */
router.post("/:id/send", requireAuth, canManage, invoicesController.send);

/**
 * @openapi
 * /invoices/{id}/payments:
 *   post:
 *     tags:
 *       - Invoices
 *     summary: Record a payment
 *     description: >
 *       Requires `invoices.mark_paid`. Sent or overdue invoices only (draft,
 *       paid and cancelled answer 422). An amount above the balance due
 *       answers 422. Reaching the total sets status paid and paidAt.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [amount, method]
 *             properties:
 *               amount: { type: number }
 *               method: { type: string, enum: [cash, bank_transfer, card, check, other] }
 *               paidAt: { type: string, format: date-time }
 *               reference: { type: string }
 *               notes: { type: string }
 *     responses:
 *       201:
 *         description: Payment recorded (InvoiceDetail)
 *       409:
 *         description: The invoice changed at the same time; try again
 *       422:
 *         description: Validation failed, overpayment or wrong status
 */
router.post("/:id/payments", requireAuth, requirePermission("invoices.mark_paid"), invoicesController.addPayment);

/**
 * @openapi
 * /invoices/{id}/mark-paid:
 *   post:
 *     tags:
 *       - Invoices
 *     summary: Record a payment for the whole balance due
 *     description: Requires `invoices.mark_paid`. method defaults to bank_transfer.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               method: { type: string, enum: [cash, bank_transfer, card, check, other] }
 *               paidAt: { type: string, format: date-time }
 *               reference: { type: string }
 *     responses:
 *       200:
 *         description: Invoice paid (InvoiceDetail)
 *       422:
 *         description: Wrong status
 */
router.post("/:id/mark-paid", requireAuth, requirePermission("invoices.mark_paid"), invoicesController.markPaid);

/**
 * @openapi
 * /invoices/{id}/cancel:
 *   post:
 *     tags:
 *       - Invoices
 *     summary: Cancel an invoice
 *     description: >
 *       Requires `invoices.manage`. Drafts, and sent / overdue invoices with
 *       nothing paid. Paid, cancelled or part-paid invoices answer 422. The
 *       reason goes in the status history.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string }
 *     responses:
 *       200:
 *         description: Invoice cancelled (InvoiceDetail)
 *       422:
 *         description: The invoice can not be cancelled
 */
router.post("/:id/cancel", requireAuth, canManage, invoicesController.cancel);

export default router;
