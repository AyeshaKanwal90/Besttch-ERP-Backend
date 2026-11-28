import { Router } from "express";
import * as activitiesController from "../controllers/crmActivities.controller";
import { requireAnyPermission, requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

/**
 * @openapi
 * /crm/activities:
 *   get:
 *     tags:
 *       - CRM
 *     summary: Activity timeline or recent activity feed
 *     description: >
 *       Newest first. With one of contactId / companyId / leadId / dealId,
 *       the record's timeline: a contact's includes its deals' and the
 *       lead it was converted from; a company's includes its contacts' and
 *       deals'. The record must be visible to the caller (else 404).
 *       Without a record, recent activity across everything the caller can
 *       see. Needs any CRM view permission.
 *     parameters:
 *       - { in: query, name: contactId, schema: { type: integer } }
 *       - { in: query, name: companyId, schema: { type: integer } }
 *       - { in: query, name: leadId, schema: { type: integer } }
 *       - { in: query, name: dealId, schema: { type: integer } }
 *       - { in: query, name: type, schema: { type: string, enum: [note, call, email, meeting, status_change] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated activities
 *       404:
 *         description: Record not found or outside the caller's scope
 *   post:
 *     tags:
 *       - CRM
 *     summary: Log a call, email, meeting or note
 *     description: >
 *       Requires `crm.activities.create`. Attach it to exactly one record
 *       the caller can see (else 404). Activities are append-only.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [type, body]
 *             properties:
 *               type: { type: string, enum: [note, call, email, meeting] }
 *               body: { type: string }
 *               occurredAt: { type: string, format: date-time }
 *               contactId: { type: integer }
 *               companyId: { type: integer }
 *               leadId: { type: integer }
 *               dealId: { type: integer }
 *     responses:
 *       201:
 *         description: Activity logged
 *       404:
 *         description: Record not found
 *       422:
 *         description: Validation failed
 */
router.get(
  "/",
  requireAuth,
  requireAnyPermission(
    "crm.contacts.view",
    "crm.contacts.view.assigned",
    "crm.leads.view",
    "crm.leads.view.assigned",
    "crm.deals.view",
    "crm.deals.view.assigned",
    "crm.tasks.view",
    "crm.tasks.view.assigned"
  ),
  activitiesController.list
);
router.post("/", requireAuth, requirePermission("crm.activities.create"), activitiesController.create);

export default router;
