import { Router } from "express";
import * as ordersController from "../controllers/orders.controller";
import { requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

const canView = requirePermission("orders.view");
const canManage = requirePermission("orders.manage");

/**
 * @openapi
 * /orders:
 *   get:
 *     tags:
 *       - Orders
 *     summary: List orders
 *     description: >
 *       Requires `orders.view`. Each order embeds company, contact,
 *       createdBy, lineCount and its latest non-cancelled invoice
 *       ({ id, number, status } or null). Money is a number.
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: Order number or company name }
 *       - { in: query, name: status, schema: { type: string, enum: [draft, confirmed, fulfilled, cancelled] } }
 *       - { in: query, name: companyId, schema: { type: integer } }
 *       - { in: query, name: from, schema: { type: string, format: date }, description: Created on or after }
 *       - { in: query, name: to, schema: { type: string, format: date }, description: Created on or before }
 *       - { in: query, name: sort, schema: { type: string, enum: [createdAt, orderNumber, subtotal] } }
 *       - { in: query, name: direction, schema: { type: string, enum: [asc, desc] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated orders
 *   post:
 *     tags:
 *       - Orders
 *     summary: Create a draft order
 *     description: >
 *       Requires `orders.manage`. Takes the next ORD-YYYY-NNNN number. The
 *       contact must belong to the company. A line's unitPrice defaults to
 *       the product's price. Lines may be empty.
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
 *               notes: { type: string }
 *               lines:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [productId, quantity]
 *                   properties:
 *                     productId: { type: integer }
 *                     quantity: { type: integer, minimum: 1 }
 *                     unitPrice: { type: number }
 *     responses:
 *       201:
 *         description: Order created (OrderDetail)
 *       422:
 *         description: Validation failed
 */
router.get("/", requireAuth, canView, ordersController.list);
router.post("/", requireAuth, canManage, ordersController.create);

/**
 * @openapi
 * /orders/{id}:
 *   get:
 *     tags:
 *       - Orders
 *     summary: Get an order with its lines
 *     description: >
 *       Requires `orders.view`. Each line has inStock (in-stock units of the
 *       product) and available (inStock minus quantities on other confirmed
 *       orders), plus the itemIds sold on fulfilment.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Order retrieved
 *       404:
 *         description: Not found
 *   patch:
 *     tags:
 *       - Orders
 *     summary: Edit a draft order
 *     description: Requires `orders.manage`. Drafts only (else 422). `lines` replaces every line.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Order updated
 *       422:
 *         description: Validation failed or the order is not a draft
 */
router.get("/:id", requireAuth, canView, ordersController.getOne);
router.patch("/:id", requireAuth, canManage, ordersController.update);

/**
 * @openapi
 * /orders/{id}/cancel:
 *   post:
 *     tags:
 *       - Orders
 *     summary: Cancel an order
 *     description: Requires `orders.manage`. Draft or confirmed orders only; fulfilled orders answer 422.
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
 *         description: Order cancelled
 *       422:
 *         description: Fulfilled or already cancelled
 */
router.post("/:id/cancel", requireAuth, canManage, ordersController.cancel);

export default router;
