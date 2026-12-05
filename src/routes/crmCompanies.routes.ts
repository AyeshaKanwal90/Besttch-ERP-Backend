import { Router } from "express";
import * as companiesController from "../controllers/crmCompanies.controller";
import { requireAnyPermission, requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

const canView = requireAnyPermission("crm.contacts.view", "crm.contacts.view.assigned");
const canManage = requirePermission("crm.contacts.manage");

/**
 * @openapi
 * /crm/companies:
 *   get:
 *     tags:
 *       - CRM
 *     summary: List companies
 *     description: >
 *       Requires `crm.contacts.view` (all companies) or
 *       `crm.contacts.view.assigned` (companies the user owns, or that have
 *       a contact owned by or a deal assigned to the user). `archived=true`
 *       lists archived companies instead and needs `crm.contacts.manage`.
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: Name, email or industry }
 *       - { in: query, name: industry, schema: { type: string } }
 *       - { in: query, name: ownerId, schema: { type: integer } }
 *       - { in: query, name: archived, schema: { type: string, enum: ["true", "false"] } }
 *       - { in: query, name: sort, schema: { type: string, enum: [name, createdAt] } }
 *       - { in: query, name: direction, schema: { type: string, enum: [asc, desc] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated companies with owner, contactCount, dealCount and openDealValue
 *       403:
 *         description: Missing permission
 *   post:
 *     tags:
 *       - CRM
 *     summary: Create a company
 *     description: Requires `crm.contacts.manage`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, example: Northwind Traders }
 *               industry: { type: string, example: Retail }
 *               email: { type: string, format: email }
 *               phone: { type: string }
 *               address: { type: string }
 *               website: { type: string }
 *               notes: { type: string }
 *               ownerId: { type: integer, nullable: true }
 *     responses:
 *       201:
 *         description: Company created
 *       422:
 *         description: Validation failed
 */
router.get("/", requireAuth, canView, companiesController.list);
router.post("/", requireAuth, canManage, companiesController.create);

/**
 * @openapi
 * /crm/companies/{id}:
 *   get:
 *     tags:
 *       - CRM
 *     summary: Get a company with its contacts and deals
 *     description: Staff only get the contacts and deals they can see.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Company retrieved
 *       404:
 *         description: Not found, archived or outside the caller's scope
 *   patch:
 *     tags:
 *       - CRM
 *     summary: Update a company
 *     description: Requires `crm.contacts.manage`. Partial body.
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
 *               industry: { type: string }
 *               email: { type: string, format: email }
 *               phone: { type: string }
 *               address: { type: string }
 *               website: { type: string }
 *               notes: { type: string }
 *               ownerId: { type: integer, nullable: true }
 *     responses:
 *       200:
 *         description: Company updated
 *       404:
 *         description: Company not found
 *       422:
 *         description: Validation failed
 *   delete:
 *     tags:
 *       - CRM
 *     summary: Archive or permanently delete a company
 *     description: >
 *       Requires `crm.contacts.manage`. Archives the company by default.
 *       `?permanent=true` removes it for good (archived companies too) and
 *       also needs `crm.delete_permanent` (super admin only). Refused while
 *       the company still has live contacts or deals.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: query, name: permanent, schema: { type: string, enum: ["true", "false"] } }
 *     responses:
 *       200:
 *         description: Company archived or deleted
 *       403:
 *         description: Permanent delete without crm.delete_permanent
 *       404:
 *         description: Company not found
 *       422:
 *         description: Company still has contacts or deals
 */
router.get("/:id", requireAuth, canView, companiesController.getOne);
router.patch("/:id", requireAuth, canManage, companiesController.update);
router.delete("/:id", requireAuth, canManage, companiesController.remove);

/**
 * @openapi
 * /crm/companies/{id}/restore:
 *   post:
 *     tags:
 *       - CRM
 *     summary: Restore an archived company
 *     description: Requires `crm.contacts.manage`.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Company restored
 *       404:
 *         description: No archived company with this id
 */
router.post("/:id/restore", requireAuth, canManage, companiesController.restore);

export default router;
