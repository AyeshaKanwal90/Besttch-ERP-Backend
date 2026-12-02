import { Router } from "express";
import * as supportController from "../controllers/support.controller";
import { requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

const canView = requirePermission("support.view");
const canReply = requirePermission("support.reply");

/**
 * @openapi
 * /support/tickets:
 *   get:
 *     tags:
 *       - Support
 *     summary: The support inbox
 *     description: >
 *       Requires `support.view`. Client requests as Ticket { id,
 *       ticketNumber, subject, status, company, contact: {id, fullName}|null,
 *       createdBy, messageCount, lastMessageAt, lastMessageFromClient,
 *       closedAt, closedBy, createdAt, updatedAt }. Default order:
 *       lastMessageAt desc.
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [open, answered, closed] } }
 *       - { in: query, name: companyId, schema: { type: integer } }
 *       - { in: query, name: search, schema: { type: string }, description: Request number, subject or company name }
 *       - { in: query, name: from, schema: { type: string, format: date }, description: Created on or after }
 *       - { in: query, name: to, schema: { type: string, format: date }, description: Created on or before }
 *       - { in: query, name: sort, schema: { type: string, enum: [lastMessageAt, createdAt] } }
 *       - { in: query, name: direction, schema: { type: string, enum: [asc, desc] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated tickets
 */
router.get("/tickets", requireAuth, canView, supportController.list);

/**
 * @openapi
 * /support/tickets/{id}:
 *   get:
 *     tags:
 *       - Support
 *     summary: One request with its conversation
 *     description: >
 *       Requires `support.view`. Ticket plus messages { id, body, author:
 *       {id, name, email, role}, fromClient, createdAt }, oldest first.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: TicketDetail
 *       404:
 *         description: Request not found
 */
router.get("/tickets/:id", requireAuth, canView, supportController.getOne);

/**
 * @openapi
 * /support/tickets/{id}/messages:
 *   post:
 *     tags:
 *       - Support
 *     summary: Reply to a request
 *     description: >
 *       Requires `support.reply`. Sets the status to
 *       answered and emails the client who opened the request. 422 "Reopen
 *       the request first" on a closed request.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [body]
 *             properties:
 *               body: { type: string, maxLength: 5000 }
 *     responses:
 *       201:
 *         description: TicketDetail
 *       422:
 *         description: Empty body, or the request is closed
 */
router.post("/tickets/:id/messages", requireAuth, canReply, supportController.reply);

/**
 * @openapi
 * /support/tickets/{id}/close:
 *   post:
 *     tags:
 *       - Support
 *     summary: Close a request
 *     description: Requires `support.reply`. Sets closedAt and closedBy. Closing a closed request changes nothing.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: TicketDetail
 */
router.post("/tickets/:id/close", requireAuth, canReply, supportController.close);

/**
 * @openapi
 * /support/tickets/{id}/reopen:
 *   post:
 *     tags:
 *       - Support
 *     summary: Reopen a closed request
 *     description: Requires `support.reply`. Sets the status back to open. Reopening an open request changes nothing.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: TicketDetail
 */
router.post("/tickets/:id/reopen", requireAuth, canReply, supportController.reopen);

export default router;
