import { Router } from "express";
import * as tasksController from "../controllers/crmTasks.controller";
import { requireAnyPermission, requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

const canView = requireAnyPermission("crm.tasks.view", "crm.tasks.view.assigned");
const canChange = requireAnyPermission("crm.tasks.manage", "crm.tasks.manage.assigned");
const canManage = requirePermission("crm.tasks.manage");

/**
 * @openapi
 * /crm/tasks:
 *   get:
 *     tags:
 *       - CRM
 *     summary: List CRM tasks
 *     description: >
 *       Requires `crm.tasks.view` (all) or `crm.tasks.view.assigned` (tasks
 *       assigned to the user). Default order: due date ascending, tasks
 *       without one last. `due` windows use the server's time zone.
 *       `archived=true` needs `crm.tasks.manage`.
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [open, done] } }
 *       - { in: query, name: due, schema: { type: string, enum: [overdue, today, week] } }
 *       - { in: query, name: assignedToId, schema: { type: integer } }
 *       - { in: query, name: contactId, schema: { type: integer } }
 *       - { in: query, name: companyId, schema: { type: integer } }
 *       - { in: query, name: leadId, schema: { type: integer } }
 *       - { in: query, name: dealId, schema: { type: integer } }
 *       - { in: query, name: archived, schema: { type: string, enum: ["true", "false"] } }
 *       - { in: query, name: sort, schema: { type: string, enum: [dueAt, createdAt, priority] } }
 *       - { in: query, name: direction, schema: { type: string, enum: [asc, desc] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated tasks, each with overdue and link
 *   post:
 *     tags:
 *       - CRM
 *     summary: Create a task
 *     description: >
 *       `crm.tasks.manage` may assign anyone (default: the caller).
 *       `crm.tasks.manage.assigned` only creates tasks for the caller
 *       (another assignee answers 403). The linked record, at most one,
 *       must be visible to the caller (else 404).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [title]
 *             properties:
 *               title: { type: string }
 *               description: { type: string }
 *               dueAt: { type: string, format: date-time }
 *               priority: { type: string, enum: [low, normal, high] }
 *               assignedToId: { type: integer }
 *               contactId: { type: integer }
 *               companyId: { type: integer }
 *               leadId: { type: integer }
 *               dealId: { type: integer }
 *     responses:
 *       201:
 *         description: Task created
 *       403:
 *         description: Assigning someone else without crm.tasks.manage
 *       404:
 *         description: Linked record not found
 *       422:
 *         description: Validation failed
 */
router.get("/", requireAuth, canView, tasksController.list);
router.post("/", requireAuth, canChange, tasksController.create);

/**
 * @openapi
 * /crm/tasks/{id}:
 *   patch:
 *     tags:
 *       - CRM
 *     summary: Update a task
 *     description: >
 *       `crm.tasks.manage` edits any task; `crm.tasks.manage.assigned` only
 *       the caller's own and can't change assignedToId (403). status `done`
 *       sets completedAt; `open` clears it.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               title: { type: string }
 *               description: { type: string }
 *               dueAt: { type: string, format: date-time }
 *               priority: { type: string, enum: [low, normal, high] }
 *               status: { type: string, enum: [open, done] }
 *               assignedToId: { type: integer }
 *     responses:
 *       200:
 *         description: Task updated
 *       403:
 *         description: Not allowed to change this task or its assignee
 *       404:
 *         description: Task not found
 *   delete:
 *     tags:
 *       - CRM
 *     summary: Archive or permanently delete a task
 *     description: >
 *       Requires `crm.tasks.manage`; `?permanent=true` also needs
 *       `crm.delete_permanent`.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: query, name: permanent, schema: { type: string, enum: ["true", "false"] } }
 *     responses:
 *       200:
 *         description: Task archived or deleted
 *       403:
 *         description: Permanent delete without crm.delete_permanent
 */
router.patch("/:id", requireAuth, canChange, tasksController.update);
router.delete("/:id", requireAuth, canManage, tasksController.remove);

/**
 * @openapi
 * /crm/tasks/{id}/restore:
 *   post:
 *     tags:
 *       - CRM
 *     summary: Restore an archived task
 *     description: Requires `crm.tasks.manage`.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Task restored
 *       404:
 *         description: No archived task with this id
 */
router.post("/:id/restore", requireAuth, canManage, tasksController.restore);

export default router;
