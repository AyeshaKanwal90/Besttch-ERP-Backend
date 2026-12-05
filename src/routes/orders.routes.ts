import { Router } from "express";
import * as ordersController from "../controllers/orders.controller";
import * as invoicesController from "../controllers/invoices.controller";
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
 *       createdBy, lineCount, its latest non-cancelled invoice
 *       ({ id, number, status } or null) and its shipment
 *       ({ id, shipmentNumber, status } or null). Money is a number.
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
 *               notes: { type: string }
 *               lines:
 *                 type: array
 *                 description: Replaces every line when given
 *                 items:
 *                   type: object
 *                   required: [productId, quantity]
 *                   properties:
 *                     productId: { type: integer }
 *                     quantity: { type: integer, minimum: 1 }
 *                     unitPrice: { type: number, description: Defaults to the product's unit price }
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
 *     description: >
 *       Requires `orders.manage`. Draft or confirmed orders only; fulfilled
 *       orders answer 422, and so do orders with a pending or packed
 *       shipment ("Delete the shipment first").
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

/**
 * @openapi
 * /orders/{id}/confirm:
 *   post:
 *     tags:
 *       - Orders
 *     summary: Confirm a draft order against stock
 *     description: >
 *       Requires `orders.manage`. Each product's requested quantity (summed
 *       over its lines) must be <= available (in stock minus other
 *       confirmed orders). Otherwise 422 "Not enough stock" with errors
 *       keyed `lines.<index>`: ["Only N available"]. Empty orders answer 422.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Order confirmed
 *       422:
 *         description: Not a draft, empty, or not enough stock
 */
router.post("/:id/confirm", requireAuth, canManage, ordersController.confirm);

/**
 * @openapi
 * /orders/{id}/fulfil:
 *   post:
 *     tags:
 *       - Orders
 *     summary: Fulfil a confirmed order
 *     description: >
 *       Requires `orders.fulfil`. In one transaction picks in-stock items for
 *       every line (the given warehouse first, then the oldest items), marks
 *       them sold at the line's unit price, writes an out/sale stock
 *       movement per item with orderId, and stores the item ids on the line.
 *       If stock ran out since confirming, 422 and nothing changes. Only one
 *       of two concurrent fulfils wins. An order with a pending or packed
 *       shipment answers 422: shipping that shipment fulfils it.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               warehouseId: { type: integer }
 *     responses:
 *       200:
 *         description: Order fulfilled
 *       422:
 *         description: Not confirmed, or not enough stock
 */
router.post("/:id/fulfil", requireAuth, requirePermission("orders.fulfil"), ordersController.fulfil);


/**
 * @openapi
 * /orders/{id}/invoice:
 *   post:
 *     tags:
 *       - Orders
 *     summary: Create a draft invoice from an order
 *     description: >
 *       Requires `invoices.manage`. Confirmed or fulfilled orders only (else
 *       422). Copies the company, billing contact and lines (description
 *       "<product name> (<sku>)"), with the current tax rate and payment
 *       terms. 409 if the order already has an invoice that isn't cancelled.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       201:
 *         description: Invoice created (InvoiceDetail)
 *       409:
 *         description: The order already has an invoice
 *       422:
 *         description: Draft or cancelled order
 */
router.post("/:id/invoice", requireAuth, requirePermission("invoices.manage"), invoicesController.createFromOrder);

export default router;
