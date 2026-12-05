import { Router } from "express";
import * as contactsController from "../controllers/crmContacts.controller";
import { requireAnyPermission, requireAuth, requirePermission } from "../middleware/auth";

const router = Router();

const canView = requireAnyPermission("crm.contacts.view", "crm.contacts.view.assigned");
const canManage = requirePermission("crm.contacts.manage");

/**
 * @openapi
 * /crm/contacts:
 *   get:
 *     tags:
 *       - CRM
 *     summary: List contacts
 *     description: >
 *       Requires `crm.contacts.view` (all) or `crm.contacts.view.assigned`
 *       (contacts the user owns). `archived=true` lists archived contacts
 *       and needs `crm.contacts.manage`.
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: Name, email, phone or company name }
 *       - { in: query, name: companyId, schema: { type: integer } }
 *       - { in: query, name: ownerId, schema: { type: integer } }
 *       - { in: query, name: archived, schema: { type: string, enum: ["true", "false"] } }
 *       - { in: query, name: sort, schema: { type: string, enum: [name, createdAt] } }
 *       - { in: query, name: direction, schema: { type: string, enum: [asc, desc] } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: per_page, schema: { type: integer, default: 15, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Paginated contacts
 *   post:
 *     tags:
 *       - CRM
 *     summary: Create a contact
 *     description: >
 *       Requires `crm.contacts.manage`. `userId` links a client-role user
 *       as the contact's portal login.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [firstName]
 *             properties:
 *               firstName: { type: string, example: Maria }
 *               lastName: { type: string, example: Lopez }
 *               email: { type: string, format: email }
 *               phone: { type: string }
 *               jobTitle: { type: string }
 *               companyId: { type: integer, nullable: true }
 *               ownerId: { type: integer, nullable: true }
 *               notes: { type: string }
 *               userId: { type: integer, nullable: true }
 *     responses:
 *       201:
 *         description: Contact created
 *       422:
 *         description: Validation failed
 */
router.get("/", requireAuth, canView, contactsController.list);
router.post("/", requireAuth, canManage, contactsController.create);

/**
 * @openapi
 * /crm/contacts/{id}:
 *   get:
 *     tags:
 *       - CRM
 *     summary: Get a contact with its deals and the lead it came from
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Contact retrieved
 *       404:
 *         description: Not found, archived or outside the caller's scope
 *   patch:
 *     tags:
 *       - CRM
 *     summary: Update a contact
 *     description: >
 *       `crm.contacts.manage` edits any field. `crm.contacts.manage.assigned`
 *       may only change `notes` on contacts the user owns; any other field
 *       answers 403.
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
 *               firstName: { type: string }
 *               lastName: { type: string }
 *               email: { type: string, format: email }
 *               phone: { type: string }
 *               jobTitle: { type: string }
 *               companyId: { type: integer, nullable: true }
 *               ownerId: { type: integer, nullable: true }
 *               notes: { type: string }
 *               userId: { type: integer, nullable: true }
 *     responses:
 *       200:
 *         description: Contact updated
 *       403:
 *         description: Field not editable with the caller's permissions
 *       404:
 *         description: Contact not found
 *   delete:
 *     tags:
 *       - CRM
 *     summary: Archive or permanently delete a contact
 *     description: >
 *       Requires `crm.contacts.manage`; `?permanent=true` also needs
 *       `crm.delete_permanent`. Refused while live deals use the contact.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *       - { in: query, name: permanent, schema: { type: string, enum: ["true", "false"] } }
 *     responses:
 *       200:
 *         description: Contact archived or deleted
 *       403:
 *         description: Permanent delete without crm.delete_permanent
 *       422:
 *         description: Contact still has deals
 */
router.get("/:id", requireAuth, canView, contactsController.getOne);
router.patch(
  "/:id",
  requireAuth,
  requireAnyPermission("crm.contacts.manage", "crm.contacts.manage.assigned"),
  contactsController.update
);
router.delete("/:id", requireAuth, canManage, contactsController.remove);

/**
 * @openapi
 * /crm/contacts/{id}/restore:
 *   post:
 *     tags:
 *       - CRM
 *     summary: Restore an archived contact
 *     description: Requires `crm.contacts.manage`.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Contact restored
 *       404:
 *         description: No archived contact with this id
 */
router.post("/:id/restore", requireAuth, canManage, contactsController.restore);

/**
 * @openapi
 * /crm/contacts/{id}/portal-user:
 *   post:
 *     tags:
 *       - CRM
 *     summary: Give a contact a client portal login
 *     description: >
 *       Requires `crm.contacts.manage` and `users.create`. The contact must
 *       belong to a company (422 otherwise). `{ userId }` links an existing
 *       active client user that isn't linked to another contact.
 *       `{ invite: true, email?, name? }` creates a client user (email
 *       defaults to the contact's email, name to its full name) with an
 *       unusable password, links it, and emails an invitation with a
 *       set-password link ($APP_URL/reset-password?token=...&invite=1, valid 72
 *       hours, redeemed with POST /auth/reset-password). An email already
 *       used by a staff/admin account is refused (422); one used by an
 *       unlinked client user is linked. 409 when the contact already has a
 *       different portal user.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               userId: { type: integer }
 *               invite: { type: boolean }
 *               email: { type: string, format: email }
 *               name: { type: string }
 *     responses:
 *       200:
 *         description: The contact, with `user` set
 *       409:
 *         description: The contact already has another portal user
 *       422:
 *         description: No company, or the user/email can't be used
 *   delete:
 *     tags:
 *       - CRM
 *     summary: Unlink a contact's portal login
 *     description: >
 *       Requires `crm.contacts.manage`. Only removes the link; the user
 *       account stays (manage it on the Users page).
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: The contact, with `user` null
 */
router.post("/:id/portal-user", requireAuth, requirePermission("crm.contacts.manage", "users.create"), contactsController.linkPortalUser);
router.delete("/:id/portal-user", requireAuth, canManage, contactsController.unlinkPortalUser);

/**
 * @openapi
 * /crm/contacts/{id}/portal-user/resend:
 *   post:
 *     tags:
 *       - CRM
 *     summary: Re-send the portal invitation
 *     description: >
 *       Requires `crm.contacts.manage` and `users.create`. Emails a new
 *       72-hour set-password link; earlier links stop working.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: integer } }
 *     responses:
 *       200:
 *         description: Invitation sent (the contact)
 *       422:
 *         description: The contact has no active portal user or no company
 */
router.post(
  "/:id/portal-user/resend",
  requireAuth,
  requirePermission("crm.contacts.manage", "users.create"),
  contactsController.resendPortalInvite
);

export default router;
