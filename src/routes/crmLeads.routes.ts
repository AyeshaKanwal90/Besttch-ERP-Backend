import { Router } from "express";
import * as leadsController from "../controllers/crmLeads.controller";
import { requireAnyPermission, requireAuth, requirePermission } from "../middleware/auth";
import { publicLeadRateLimiter } from "../middleware/rateLimit";

const router = Router();

const canView = requireAnyPermission("crm.leads.view", "crm.leads.view.assigned");
const canChange = requireAnyPermission("crm.leads.manage", "crm.leads.manage.assigned");
const canManage = requirePermission("crm.leads.manage");

/**
 * @openapi
 * /crm/leads/public:
 *   post:
 *     tags:
 *       - CRM
 *     summary: Submit the public website contact form
 *     description: >
 *       No login needed; limited to 10 submissions per 15 minutes per IP.
 *       Stored as a lead with source `website` and status `new`. `website`
 *       is a honeypot: when it is filled in the answer is still 201 (with
 *       `id: null`) but nothing is stored.
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email]
 *             properties:
 *               name: { type: string, example: Sam Carter }
 *               email: { type: string, format: email }
 *               phone: { type: string }
 *               companyName: { type: string }
 *               service: { type: string }
 *               message: { type: string }
 *               website: { type: string, description: Honeypot - leave empty }
 *     responses:
 *       201:
 *         description: Enquiry received, { id }
 *       422:
 *         description: Validation failed
 *       429:
 *         description: Too many submissions
 */
router.post("/public", publicLeadRateLimiter, leadsController.createPublic);

/**
 * @openapi
 * /crm/leads:
 *   get:
 *     tags:
 *       - CRM
 *     summary: List leads
 *     description: >
 *       Requires `crm.leads.view` (all) or `crm.leads.view.assigned` (leads
 *       assigned to the user). `archived=true` needs `crm.leads.manage`.
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: Name, email or company name }
 *       - { in: query, name: status, schema: { type: string, enum: [new, contacted, qualified, won, lost] } }
 *       - { in: query, name: source, schema: { type: string, enum: [website, referral, phone, email, social, other] } }
 *       - { in: query, name: assignedToId, schema: { type: string }, description: A user id or `unassigned` }
 *       - { in: query, name: from, schema: { type: string, format: date }, description: Created on or after }
 *       - { in: query, name: to, schema: { type: string, format: date }, description: Created on or before }
 *       - { in: query, name: converted, schema: { type: string, enum: ["true", "false"] } }
 *       - { in: query, name: archived, schema: { type: string, enum: ["true", "false"] } }
 *       - { in: query, name: sort, schema: { type: string, enum: [createdAt, name, status] } }
 *       - { in: query, name: direction, schema: { type: string, enum: [asc, desc] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated leads
 *   post:
 *     tags:
 *       - CRM
 *     summary: Create a lead
 *     description: Requires `crm.leads.manage`. Status `lost` needs a lostReason.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string }
 *               email: { type: string, format: email }
 *               phone: { type: string }
 *               companyName: { type: string }
 *               service: { type: string }
 *               message: { type: string }
 *               source: { type: string, enum: [website, referral, phone, email, social, other] }
 *               status: { type: string, enum: [new, contacted, qualified, won, lost] }
 *               assignedToId: { type: integer, nullable: true }
 *               notes: { type: string }
 *               lostReason: { type: string }
 *     responses:
 *       201:
 *         description: Lead created
 *       422:
 *         description: Validation failed
 */
router.get("/", requireAuth, canView, leadsController.list);
router.post("/", requireAuth, canManage, leadsController.create);

/**
 * @openapi
 * /crm/leads/{id}:
 *   get:
 *     tags:
 *       - CRM
 *     summary: Get a lead
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Lead retrieved
 *       404:
 *         description: Not found, archived or outside the caller's scope
 *   patch:
 *     tags:
 *       - CRM
 *     summary: Update a lead
 *     description: >
 *       `crm.leads.manage` changes every field. `crm.leads.manage.assigned`
 *       may only change status, notes and lostReason of leads assigned to
 *       the user (other fields answer 403). Status `lost` needs a
 *       lostReason. A status change writes a `status_change` activity.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       description: Any of the create fields
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string }
 *               email: { type: string, format: email }
 *               phone: { type: string }
 *               companyName: { type: string }
 *               service: { type: string }
 *               message: { type: string }
 *               source: { type: string, enum: [website, referral, phone, email, social, other] }
 *               status: { type: string, enum: [new, contacted, qualified, won, lost] }
 *               assignedToId: { type: integer, nullable: true }
 *               notes: { type: string }
 *               lostReason: { type: string }
 *     responses:
 *       200:
 *         description: Lead updated
 *       403:
 *         description: Field not editable with the caller's permissions
 *       404:
 *         description: Lead not found
 *       422:
 *         description: Validation failed
 *   delete:
 *     tags:
 *       - CRM
 *     summary: Archive or permanently delete a lead
 *     description: >
 *       Requires `crm.leads.manage`; `?permanent=true` also needs
 *       `crm.delete_permanent`.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: query, name: permanent, schema: { type: string, enum: ["true", "false"] } }
 *     responses:
 *       200:
 *         description: Lead archived or deleted
 *       403:
 *         description: Permanent delete without crm.delete_permanent
 */
router.get("/:id", requireAuth, canView, leadsController.getOne);
router.patch("/:id", requireAuth, canChange, leadsController.update);
router.delete("/:id", requireAuth, canManage, leadsController.remove);

/**
 * @openapi
 * /crm/leads/{id}/convert:
 *   post:
 *     tags:
 *       - CRM
 *     summary: Convert a lead into a contact, company and deal
 *     description: >
 *       Requires `crm.leads.manage`, or `crm.leads.manage.assigned` on a lead
 *       assigned to the user. One transaction. Creates a contact from the
 *       lead (or links `contactId`), uses `companyId` or a company with the
 *       lead's company name (case-insensitive) or creates one, and unless
 *       `createDeal` is false creates a deal at the top of the `qualified`
 *       column. New records are owned by the lead's assignee (or the
 *       caller). The lead's status becomes `qualified` if it was new or
 *       contacted. Answers { lead, contact, company, deal } where deal is
 *       null when no deal was created.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               contactId: { type: integer }
 *               companyId: { type: integer }
 *               createCompany: { type: boolean }
 *               createDeal: { type: boolean, default: true }
 *               dealTitle: { type: string }
 *               dealValue: { type: number }
 *               expectedCloseDate: { type: string, format: date }
 *     responses:
 *       200:
 *         description: Lead converted
 *       404:
 *         description: Lead not found
 *       409:
 *         description: Lead already converted
 *       422:
 *         description: Lead is lost, or validation failed
 */
router.post("/:id/convert", requireAuth, canChange, leadsController.convert);

/**
 * @openapi
 * /crm/leads/{id}/restore:
 *   post:
 *     tags:
 *       - CRM
 *     summary: Restore an archived lead
 *     description: Requires `crm.leads.manage`.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Lead restored
 *       404:
 *         description: No archived lead with this id
 */
router.post("/:id/restore", requireAuth, canManage, leadsController.restore);

export default router;
