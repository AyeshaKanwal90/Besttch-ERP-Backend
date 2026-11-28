import { Router } from "express";
import * as settingsController from "../controllers/settings.controller";
import { requireAnyPermission, requireAuth, requirePermission } from "../middleware/auth";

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
 *       taxRate, paymentTermsDays, companyName, companyAddress,
 *       companyEmail, companyPhone }. Unset values come back as their
 *       defaults (tax 0%, 30 days, "BestTech Solutions LLC", others "").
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
 *       Requires `settings.business`. Partial update; fields left out keep
 *       their value. `currency` is read only (always USD). New invoices
 *       copy the tax rate and payment terms at creation.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               taxRate: { type: number, minimum: 0, maximum: 100, example: 8.25 }
 *               paymentTermsDays: { type: integer, minimum: 0, maximum: 365, example: 30 }
 *               companyName: { type: string }
 *               companyAddress: { type: string }
 *               companyEmail: { type: string, format: email }
 *               companyPhone: { type: string }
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

export default router;
