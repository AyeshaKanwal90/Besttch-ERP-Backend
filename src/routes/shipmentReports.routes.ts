import { Router } from "express";
import * as reportsController from "../controllers/shipmentReports.controller";
import { requireAnyPermission, requireAuth } from "../middleware/auth";

const router = Router();

const canView = requireAnyPermission("shipment_reports.view", "shipment_reports.view.team");

/**
 * @openapi
 * /shipments/reports/summary:
 *   get:
 *     tags:
 *       - Logistics
 *     summary: Shipment report summary
 *     description: >
 *       `shipment_reports.view` covers every shipment, `.team` only those
 *       assigned to the caller (`scope` says which). Shipments are chosen by
 *       createdAt (from/to inclusive) and carrier ("Unassigned" = none).
 *       totals: created, per-status counts, inTransit (shipped, not
 *       delivered), delayed (flagged and not delivered), everDelayed,
 *       onTimeRate (0..1, delivered by the end of the expected day, among
 *       delivered shipments with an expected date), avgTransitDays
 *       (shippedAt -> deliveredAt) and avgFulfilmentDays (createdAt ->
 *       shippedAt), both 1 decimal and 0 when there is nothing to average.
 *       byCarrier (most shipments first; delayed = flagged, delivered or not)
 *       and byPeriod (weeks starting Monday over the window, or the last 12 weeks).
 *     parameters:
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *       - { in: query, name: carrier, schema: { type: string } }
 *     responses:
 *       200:
 *         description: "{ totals, byCarrier, byPeriod, scope }"
 */
router.get("/summary", requireAuth, canView, reportsController.summary);

/**
 * @openapi
 * /shipments/reports/history:
 *   get:
 *     tags:
 *       - Logistics
 *     summary: Status and delay history
 *     description: >
 *       Same permissions and scope as the summary. Paginated status_change,
 *       delay_flagged and delay_cleared events, newest first, as
 *       { id, at, shipment { id, shipmentNumber }, type, fromStatus, toStatus, note, user }.
 *       from/to filter on the event time (inclusive); status on the status moved to.
 *     parameters:
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *       - { in: query, name: status, schema: { type: string, enum: [pending, packed, shipped, delivered] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated events
 */
router.get("/history", requireAuth, canView, reportsController.history);

export default router;
