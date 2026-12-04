import { Router } from "express";
import * as auditController from "../controllers/audit.controller";
import { requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

/**
 * @openapi
 * /audit-logs:
 *   get:
 *     tags:
 *       - Audit log
 *     summary: List audit log entries, newest first
 *     description: >
 *       Requires `audit.view` (super admin only). The log is append-only:
 *       there are no update or delete endpoints. Each entry is
 *       { id, at, actor: { id, name, email } | null, actorEmail, action,
 *       entityType, entityId, summary, meta, ip }. `actor` is null for
 *       system jobs (actorEmail "system") and for users deleted since;
 *       actorEmail keeps the address at the time.
 *     parameters:
 *       - { in: query, name: actorId, schema: { type: integer } }
 *       - in: query
 *         name: action
 *         description: Exact action (`invoice.issued`) or a prefix ending in a dot (`invoice.`)
 *         schema: { type: string }
 *       - { in: query, name: entityType, schema: { type: string, example: invoice } }
 *       - { in: query, name: entityId, schema: { type: string } }
 *       - { in: query, name: from, description: Inclusive start (date or date-time), schema: { type: string, example: "2026-12-01" } }
 *       - { in: query, name: to, description: "End; a plain date includes that whole day", schema: { type: string, example: "2026-12-31" } }
 *       - { in: query, name: search, description: Matches the summary or actor email, schema: { type: string } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 25, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated entries
 *       403:
 *         description: Missing permission (admins, staff and clients)
 *       422:
 *         description: Invalid filter
 */
router.get("/", requireAuth, requirePermission("audit.view"), auditController.list);

/**
 * @openapi
 * /audit-logs/actions:
 *   get:
 *     tags:
 *       - Audit log
 *     summary: Distinct recorded actions with counts
 *     description: >
 *       Requires `audit.view`. Returns [{ action, count }] sorted by action,
 *       for the action filter dropdown.
 *     responses:
 *       200:
 *         description: Actions retrieved
 *       403:
 *         description: Missing permission
 */
router.get("/actions", requireAuth, requirePermission("audit.view"), auditController.actions);

export default router;
