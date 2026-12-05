import { Router } from "express";
import * as dealsController from "../controllers/crmDeals.controller";
import { requireAnyPermission, requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

const canView = requireAnyPermission("crm.deals.view", "crm.deals.view.assigned");
const canManage = requirePermission("crm.deals.manage");

/**
 * @openapi
 * /crm/deals:
 *   get:
 *     tags:
 *       - CRM
 *     summary: List deals
 *     description: >
 *       Requires `crm.deals.view` (all) or `crm.deals.view.assigned` (deals
 *       assigned to the user). `archived=true` needs `crm.deals.manage`.
 *       `value` is a number.
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: Title or company name }
 *       - { in: query, name: stage, schema: { type: string, enum: [new, contacted, qualified, won, lost] } }
 *       - { in: query, name: assignedToId, schema: { type: integer } }
 *       - { in: query, name: companyId, schema: { type: integer } }
 *       - { in: query, name: contactId, schema: { type: integer } }
 *       - { in: query, name: archived, schema: { type: string, enum: ["true", "false"] } }
 *       - { in: query, name: sort, schema: { type: string, enum: [createdAt, value, expectedCloseDate] } }
 *       - { in: query, name: direction, schema: { type: string, enum: [asc, desc] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated deals
 *   post:
 *     tags:
 *       - CRM
 *     summary: Create a deal
 *     description: >
 *       Requires `crm.deals.manage`. The deal goes on top of its stage
 *       column. A `lost` deal needs a lostReason.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title]
 *             properties:
 *               title: { type: string }
 *               value: { type: number, example: 2500 }
 *               stage: { type: string, enum: [new, contacted, qualified, won, lost] }
 *               expectedCloseDate: { type: string, format: date }
 *               companyId: { type: integer, nullable: true }
 *               contactId: { type: integer, nullable: true }
 *               leadId: { type: integer, nullable: true }
 *               assignedToId: { type: integer, nullable: true }
 *               notes: { type: string }
 *               lostReason: { type: string }
 *     responses:
 *       201:
 *         description: Deal created
 *       422:
 *         description: Validation failed
 */
router.get("/", requireAuth, canView, dealsController.list);
router.post("/", requireAuth, canManage, dealsController.create);

/**
 * @openapi
 * /crm/deals/board:
 *   get:
 *     tags:
 *       - CRM
 *     summary: The pipeline board
 *     description: >
 *       All five stages in pipeline order, each as { stage, deals, count,
 *       totalValue } with deals ordered by position. Scoped like the list.
 *     parameters:
 *       - { in: query, name: search, schema: { type: string } }
 *       - { in: query, name: assignedToId, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Board retrieved
 */
router.get("/board", requireAuth, canView, dealsController.board);

/**
 * @openapi
 * /crm/deals/{id}:
 *   get:
 *     tags:
 *       - CRM
 *     summary: Get a deal
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Deal retrieved
 *       404:
 *         description: Not found, archived or outside the caller's scope
 *   patch:
 *     tags:
 *       - CRM
 *     summary: Update a deal
 *     description: Requires `crm.deals.manage`. `stage` is not accepted here; use the move endpoint.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       description: Any of the create fields except stage (use /move)
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               title: { type: string }
 *               value: { type: number, example: 2500 }
 *               expectedCloseDate: { type: string, format: date }
 *               companyId: { type: integer, nullable: true }
 *               contactId: { type: integer, nullable: true }
 *               leadId: { type: integer, nullable: true }
 *               assignedToId: { type: integer, nullable: true }
 *               notes: { type: string }
 *               lostReason: { type: string }
 *     responses:
 *       200:
 *         description: Deal updated
 *       422:
 *         description: Validation failed (including a stage in the body)
 *   delete:
 *     tags:
 *       - CRM
 *     summary: Archive or permanently delete a deal
 *     description: >
 *       Requires `crm.deals.manage`; `?permanent=true` also needs
 *       `crm.delete_permanent`.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: query, name: permanent, schema: { type: string, enum: ["true", "false"] } }
 *     responses:
 *       200:
 *         description: Deal archived or deleted
 *       403:
 *         description: Permanent delete without crm.delete_permanent
 */
router.get("/:id", requireAuth, canView, dealsController.getOne);
router.patch("/:id", requireAuth, canManage, dealsController.update);
router.delete("/:id", requireAuth, canManage, dealsController.remove);

/**
 * @openapi
 * /crm/deals/{id}/move:
 *   post:
 *     tags:
 *       - CRM
 *     summary: Move a deal on the pipeline board
 *     description: >
 *       Requires `crm.deals.manage`, or `crm.deals.move.assigned` for deals
 *       assigned to the user. Puts the deal at `position` (default 0, the
 *       top) of the `stage` column and renumbers the source and target
 *       columns. `lost` needs a lostReason. Entering won/lost sets
 *       closedAt; leaving them clears closedAt and lostReason. A stage
 *       change writes a `status_change` activity; a reorder writes none.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [stage]
 *             properties:
 *               stage: { type: string, enum: [new, contacted, qualified, won, lost] }
 *               position: { type: integer, minimum: 0 }
 *               lostReason: { type: string }
 *     responses:
 *       200:
 *         description: Deal moved
 *       403:
 *         description: Deal not assigned to the user
 *       404:
 *         description: Deal not found
 *       422:
 *         description: Validation failed
 */
router.post(
  "/:id/move",
  requireAuth,
  requireAnyPermission("crm.deals.manage", "crm.deals.move.assigned"),
  dealsController.move
);

/**
 * @openapi
 * /crm/deals/{id}/restore:
 *   post:
 *     tags:
 *       - CRM
 *     summary: Restore an archived deal
 *     description: Requires `crm.deals.manage`. The deal goes back on top of its column.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Deal restored
 *       404:
 *         description: No archived deal with this id
 */
router.post("/:id/restore", requireAuth, canManage, dealsController.restore);

export default router;
