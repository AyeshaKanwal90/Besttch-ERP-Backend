import { Router } from "express";
import * as crmController from "../controllers/crm.controller";
import { requireAnyPermission, requireAuth } from "../middleware/auth";
import companiesRoutes from "./crmCompanies.routes";
import contactsRoutes from "./crmContacts.routes";
import leadsRoutes from "./crmLeads.routes";
import dealsRoutes from "./crmDeals.routes";
import tasksRoutes from "./crmTasks.routes";
import activitiesRoutes from "./crmActivities.routes";
import reportsRoutes from "./crmReports.routes";

const router = Router();

/**
 * @openapi
 * /crm/assignees:
 *   get:
 *     tags:
 *       - CRM
 *     summary: Users CRM records can be assigned to
 *     description: >
 *       Active super admin, admin and staff users ordered by name, each as
 *       { id, name, email, role }. Requires any of `crm.contacts.manage`,
 *       `crm.leads.manage`, `crm.deals.manage` or `crm.tasks.manage`.
 *     responses:
 *       200:
 *         description: Assignable users
 *       403:
 *         description: Missing permission
 */
router.get(
  "/assignees",
  requireAuth,
  requireAnyPermission("crm.contacts.manage", "crm.leads.manage", "crm.deals.manage", "crm.tasks.manage"),
  crmController.assignees
);

router.use("/companies", companiesRoutes);
router.use("/contacts", contactsRoutes);
router.use("/leads", leadsRoutes);
router.use("/deals", dealsRoutes);
router.use("/tasks", tasksRoutes);
router.use("/activities", activitiesRoutes);
router.use("/reports", reportsRoutes);

export default router;
