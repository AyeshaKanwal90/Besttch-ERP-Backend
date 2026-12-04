import { Router } from "express";
import * as settingsController from "../controllers/settings.controller";
import { requireAnyPermission, requireAuth, requirePermission } from "../middleware/auth";
import { singleLogoUpload } from "../middleware/upload";

const router = Router();

/**
 * @openapi
 * /settings/business:
 *   get:
 *     tags:
 *       - Settings
 *     summary: Business settings used on orders and invoices
 *     description: >
 *       Requires any of `invoices.view`, `invoices.view.limited`,
 *       `invoices.manage` or `settings.business`. Returns { currency,
 *       currencySymbol, taxRate, paymentTermsDays, companyName,
 *       companyAddress, companyEmail, companyPhone, invoicePrefix,
 *       lowStockDefault, logoUrl }. Unset values come back as their
 *       defaults (USD, tax 0%, 30 days, "BestTech Solutions LLC", prefix
 *       INV, low-stock default 5, no logo, others "").
 *     responses:
 *       200:
 *         description: Settings retrieved
 *       403:
 *         description: Missing permission
 *   patch:
 *     tags:
 *       - Settings
 *     summary: Change business settings
 *     description: >
 *       Requires `settings.business` (admin and super admin). Partial
 *       update; fields left out keep their value. `currencySymbol` and
 *       `logoUrl` are read only and ignored. New invoices copy the
 *       currency, tax rate and payment terms at creation; existing
 *       invoices keep theirs. A new `invoicePrefix` starts its own
 *       sequence (`<prefix>-YYYY-0001`); issued numbers never change.
 *       Recorded in the audit log as `settings.business_updated`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               currency: { type: string, enum: [USD, EUR, GBP, CAD, AUD, AED, PKR, INR] }
 *               taxRate: { type: number, minimum: 0, maximum: 100, example: 8.25 }
 *               paymentTermsDays: { type: integer, minimum: 0, maximum: 365, example: 30 }
 *               companyName: { type: string }
 *               companyAddress: { type: string }
 *               companyEmail: { type: string, format: email }
 *               companyPhone: { type: string }
 *               invoicePrefix: { type: string, pattern: "^[A-Za-z0-9]{2,10}$", description: Uppercased, example: INV }
 *               lowStockDefault: { type: integer, minimum: 0, maximum: 100000, example: 5 }
 *     responses:
 *       200:
 *         description: Settings updated
 *       403:
 *         description: Missing permission
 *       422:
 *         description: Validation failed
 */
router.get(
  "/business",
  requireAuth,
  requireAnyPermission("invoices.view", "invoices.view.limited", "invoices.manage", "settings.business"),
  settingsController.getBusiness
);
router.patch("/business", requireAuth, requirePermission("settings.business"), settingsController.updateBusiness);

/**
 * @openapi
 * /settings/business/logo:
 *   post:
 *     tags:
 *       - Settings
 *     summary: Upload the company logo
 *     description: >
 *       Requires `settings.business`. PNG, JPEG or WebP, at most 1 MB; the
 *       type is checked from the file's bytes. Replaces (and deletes) any
 *       previous logo. Shown on invoice PDFs (PNG/JPEG). Returns the
 *       business settings with the new `logoUrl`.
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [logo]
 *             properties:
 *               logo: { type: string, format: binary }
 *     responses:
 *       200:
 *         description: Logo updated
 *       403:
 *         description: Missing permission
 *       422:
 *         description: Missing file, wrong type or larger than 1 MB
 *   delete:
 *     tags:
 *       - Settings
 *     summary: Remove the company logo
 *     description: Requires `settings.business`. Returns the business settings with `logoUrl` null.
 *     responses:
 *       200:
 *         description: Logo removed
 *       403:
 *         description: Missing permission
 */
router.post("/business/logo", requireAuth, requirePermission("settings.business"), singleLogoUpload, settingsController.uploadLogo);
router.delete("/business/logo", requireAuth, requirePermission("settings.business"), settingsController.removeLogo);

/**
 * @openapi
 * /settings/system:
 *   get:
 *     tags:
 *       - Settings
 *     summary: System settings (super admin)
 *     description: >
 *       Requires `settings.system` (super admin only; admins get 403).
 *       Returns { mailFromName, mailFromEmail, supportEmail,
 *       portalInvitesEnabled, smtpConfigured, appUrl }. The three text
 *       fields are overrides: "" means the environment value (MAIL_FROM,
 *       and for the support inbox companyEmail then SUPPORT_EMAIL) is used.
 *       smtpConfigured and appUrl are read only, from the environment.
 *     responses:
 *       200:
 *         description: Settings retrieved
 *       403:
 *         description: Missing permission
 *   patch:
 *     tags:
 *       - Settings
 *     summary: Change system settings
 *     description: >
 *       Requires `settings.system`. Partial update. With
 *       portalInvitesEnabled false, portal invitations and resends answer
 *       422. Recorded in the audit log as `settings.system_updated`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               mailFromName: { type: string, example: BestTech Billing }
 *               mailFromEmail: { type: string, format: email }
 *               supportEmail: { type: string, format: email }
 *               portalInvitesEnabled: { type: boolean }
 *     responses:
 *       200:
 *         description: Settings updated
 *       403:
 *         description: Missing permission
 *       422:
 *         description: Validation failed
 */
router.get("/system", requireAuth, requirePermission("settings.system"), settingsController.getSystem);
router.patch("/system", requireAuth, requirePermission("settings.system"), settingsController.updateSystem);

/**
 * @openapi
 * /settings/system/test-email:
 *   post:
 *     tags:
 *       - Settings
 *     summary: Send a test email
 *     description: >
 *       Requires `settings.system`. Sends a short email with the current
 *       sender settings. Without SMTP configured it is written to the
 *       server log (still 200, `smtpConfigured: false`).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [to]
 *             properties:
 *               to: { type: string, format: email }
 *     responses:
 *       200:
 *         description: "Sent: { to, smtpConfigured }"
 *       403:
 *         description: Missing permission
 *       422:
 *         description: Invalid address
 *       502:
 *         description: The SMTP server refused the message (message has the SMTP error)
 */
router.post("/system/test-email", requireAuth, requirePermission("settings.system"), settingsController.testEmail);

export default router;
