import { Router } from "express";
import * as shipmentsController from "../controllers/shipments.controller";
import { requireAnyPermission, requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

const canView = requireAnyPermission("shipments.view", "shipments.view.assigned", "shipments.view.own");
const canUpdate = requirePermission("shipments.update_status");
const canManage = requirePermission("shipments.manage");

/**
 * @openapi
 * /shipments:
 *   get:
 *     tags:
 *       - Logistics
 *     summary: List shipments
 *     description: >
 *       Requires `shipments.view` (all), `shipments.view.assigned` (assigned
 *       to the caller) or `shipments.view.own` (the company of the CRM
 *       contact linked to the caller; ClientShipment shapes with status and
 *       tracking only). Each Shipment embeds order, company, assignedTo,
 *       createdBy, itemCount and overdue (not delivered, expected before today).
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: Shipment number, tracking number, order number or company }
 *       - { in: query, name: status, schema: { type: string, enum: [pending, packed, shipped, delivered] } }
 *       - { in: query, name: carrier, schema: { type: string } }
 *       - { in: query, name: assignedToId, schema: { type: string }, description: A user id or `unassigned` }
 *       - { in: query, name: companyId, schema: { type: integer } }
 *       - { in: query, name: orderId, schema: { type: integer } }
 *       - { in: query, name: delayed, schema: { type: boolean } }
 *       - { in: query, name: from, schema: { type: string, format: date }, description: Created on or after }
 *       - { in: query, name: to, schema: { type: string, format: date }, description: Created on or before }
 *       - { in: query, name: sort, schema: { type: string, enum: [createdAt, expectedDeliveryAt, shipmentNumber, status] } }
 *       - { in: query, name: direction, schema: { type: string, enum: [asc, desc] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated shipments
 *   post:
 *     tags:
 *       - Logistics
 *     summary: Create a shipment for an order
 *     description: >
 *       Requires `shipments.create`. One shipment per order (409 "Order
 *       already has shipment SHP-..."). From a confirmed order it picks
 *       in-stock items for every line (warehouseId first, then the oldest;
 *       items on other unshipped shipments are skipped; not enough -> 422
 *       with `lines.<index>` errors) and sells them when shipped
 *       (stockOnShip true). From a fulfilled order it carries the sold items
 *       (stockOnShip false). Draft or cancelled orders answer 422. Takes the
 *       next SHP-YYYY-NNNN number. assignedToId must be an active internal user.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [orderId]
 *             properties:
 *               orderId: { type: integer }
 *               carrier: { type: string }
 *               trackingNumber: { type: string }
 *               assignedToId: { type: integer, nullable: true }
 *               expectedDeliveryAt: { type: string, format: date, nullable: true }
 *               warehouseId: { type: integer, nullable: true }
 *               notes: { type: string }
 *     responses:
 *       201:
 *         description: Shipment created (ShipmentDetail)
 *       409:
 *         description: The order already has a shipment
 *       422:
 *         description: Validation failed, wrong order status or not enough stock
 */
router.get("/", requireAuth, canView, shipmentsController.list);
router.post("/", requireAuth, requirePermission("shipments.create"), shipmentsController.create);

/**
 * @openapi
 * /shipments/carriers:
 *   get:
 *     tags:
 *       - Logistics
 *     summary: Carriers in use
 *     description: Distinct carriers on the shipments the caller can see, A-Z (for filters and autocomplete).
 *     responses:
 *       200:
 *         description: string[]
 */
router.get("/carriers", requireAuth, canView, shipmentsController.carriers);

/**
 * @openapi
 * /shipments/board:
 *   get:
 *     tags:
 *       - Logistics
 *     summary: Fulfilment board
 *     description: >
 *       Requires `fulfilment.view`. `{ columns: [{ status, shipments, count }] }`
 *       for pending, packed, shipped and delivered, in that order. Open
 *       columns are ordered by expectedDeliveryAt (no date last), then
 *       createdAt; delivered shows the last `deliveredDays` days, newest
 *       first. Without `shipments.view` only shipments assigned to the caller.
 *     parameters:
 *       - { in: query, name: search, schema: { type: string } }
 *       - { in: query, name: assignedToId, schema: { type: string }, description: A user id or `unassigned` }
 *       - { in: query, name: carrier, schema: { type: string } }
 *       - { in: query, name: deliveredDays, schema: { type: integer, default: 14 } }
 *     responses:
 *       200:
 *         description: Board columns
 */
router.get("/board", requireAuth, requirePermission("fulfilment.view"), shipmentsController.board);

/**
 * @openapi
 * /shipments/{id}:
 *   get:
 *     tags:
 *       - Logistics
 *     summary: Get a shipment
 *     description: >
 *       ShipmentDetail (items with item { id, itemCode, serialNumber, status }
 *       and product, warehouse, stockOnShip), or ClientShipment for
 *       `shipments.view.own` users. 404 when outside the caller's scope.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Shipment retrieved
 *       404:
 *         description: Not found
 *   patch:
 *     tags:
 *       - Logistics
 *     summary: Edit a shipment
 *     description: >
 *       `shipments.manage` edits every field (assigning writes an `assigned`
 *       event). Staff with `shipments.update_status` may change only notes,
 *       trackingNumber and carrier of shipments assigned to them; any other
 *       field answers 403.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               carrier: { type: string, nullable: true }
 *               trackingNumber: { type: string, nullable: true }
 *               assignedToId: { type: integer, nullable: true }
 *               expectedDeliveryAt: { type: string, format: date, nullable: true }
 *               notes: { type: string, nullable: true }
 *     responses:
 *       200:
 *         description: Shipment updated (ShipmentDetail)
 *       403:
 *         description: Field not allowed for the caller
 *   delete:
 *     tags:
 *       - Logistics
 *     summary: Delete a pending or packed shipment
 *     description: >
 *       Requires `shipments.manage`. Releases the picked items. Shipped or
 *       delivered shipments, and ones that already sold stock, answer 422.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Shipment deleted (data null)
 *       422:
 *         description: Not pending or packed
 */
router.get("/:id", requireAuth, canView, shipmentsController.getOne);
router.patch("/:id", requireAuth, requireAnyPermission("shipments.manage", "shipments.update_status"), shipmentsController.update);
router.delete("/:id", requireAuth, canManage, shipmentsController.remove);

/**
 * @openapi
 * /shipments/{id}/timeline:
 *   get:
 *     tags:
 *       - Logistics
 *     summary: Shipment timeline
 *     description: >
 *       ShipmentEvent[] oldest first (created, status_change, delay_flagged,
 *       delay_cleared, note, assigned). `shipments.view.own` users get the
 *       status and delay events only, with note and user null.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Events
 */
router.get("/:id/timeline", requireAuth, canView, shipmentsController.timeline);

/**
 * @openapi
 * /shipments/{id}/status:
 *   patch:
 *     tags:
 *       - Logistics
 *     summary: Move a shipment
 *     description: >
 *       Requires `shipments.update_status` or `fulfilment.move` (staff:
 *       assigned shipments only). Forward one step at a time (pending ->
 *       packed -> shipped -> delivered); skipping answers 422. Back one step
 *       needs `shipments.manage` (403) and a note (422); shipped -> packed
 *       does not restore stock, delivered -> shipped clears deliveredAt.
 *       Shipping needs a carrier (on the shipment or in the body) and sets
 *       shippedAt; with stockOnShip it sells the items in one transaction
 *       (out/sale movements with orderId and shipmentId) and fulfils the
 *       order, never twice. 409 if someone else moved it first.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [pending, packed, shipped, delivered] }
 *               note: { type: string }
 *               carrier: { type: string }
 *               trackingNumber: { type: string }
 *     responses:
 *       200:
 *         description: Shipment moved (ShipmentDetail)
 *       422:
 *         description: Illegal move, missing note or carrier, or an item is no longer in stock
 */
router.patch(
  "/:id/status",
  requireAuth,
  requireAnyPermission("shipments.update_status", "fulfilment.move"),
  shipmentsController.move
);

/**
 * @openapi
 * /shipments/{id}/delay:
 *   post:
 *     tags:
 *       - Logistics
 *     summary: Flag or clear a delay
 *     description: >
 *       Requires `shipments.update_status` (staff: assigned only). Flagging
 *       needs a reason (422); an expectedDeliveryAt in the body moves the
 *       expected date. Delivered shipments answer 422.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [isDelayed]
 *             properties:
 *               isDelayed: { type: boolean }
 *               reason: { type: string }
 *               expectedDeliveryAt: { type: string, format: date }
 *     responses:
 *       200:
 *         description: ShipmentDetail
 */
router.post("/:id/delay", requireAuth, canUpdate, shipmentsController.delay);

/**
 * @openapi
 * /shipments/{id}/notes:
 *   post:
 *     tags:
 *       - Logistics
 *     summary: Add a note to the timeline
 *     description: Requires `shipments.update_status` (staff assigned only).
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [note]
 *             properties:
 *               note: { type: string }
 *     responses:
 *       201:
 *         description: ShipmentEvent
 */
router.post("/:id/notes", requireAuth, canUpdate, shipmentsController.addNote);

export default router;
