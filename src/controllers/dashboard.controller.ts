import { Request, Response } from "express";
import { asyncHandler } from "../utils/asyncHandler";
import { success } from "../utils/apiResponse";
import { prisma } from "../config/prisma";
import { hasPermission } from "../services/permissions.service";
import { countLowStockProducts, countOutOfStockProducts, getStockValue } from "../services/inventoryReports.service";
import { crmActor } from "../services/crmAccess";
import { getDashboardStats as getCrmStats } from "../services/crmReports.service";
import { getDashboardStats as getErpStats } from "../services/accounts.service";
import { getDashboardStats as getLogisticsStats } from "../services/shipmentReports.service";
import { getSupportStats } from "../services/supportTickets.service";
import { getSystemDashboard } from "../services/systemDashboard.service";

export const stats = asyncHandler(async (req: Request, res: Response) => {
  // Stock value is financial data; only roles that can see inventory
  // reports get it (staff don't by default).
  const canSeeValue = req.user ? await hasPermission(req.user.roleName, "inventory_reports.view") : false;

  const [totalUsers, activeUsers, totalRoles, totalProducts, totalWarehouses, lowStockItems, outOfStockProducts, stock, crm, erp, logistics, support] = await Promise.all([
    prisma.user.count({ where: { deletedAt: null } }),
    prisma.user.count({ where: { deletedAt: null, status: "active" } }),
    prisma.role.count(),
    prisma.product.count({ where: { deletedAt: null } }),
    prisma.warehouse.count(),
    countLowStockProducts(),
    countOutOfStockProducts(),
    getStockValue(),
    // Scoped like the CRM lists (staff: their own records); null without CRM access.
    crmActor(req).then(getCrmStats),
    // Money figures only for invoices.view / accounts.view; null without ERP access.
    crmActor(req).then((actor) => getErpStats(actor.permissions)),
    // Scoped like the shipment lists (staff: assigned); null without shipment access.
    crmActor(req).then(getLogisticsStats),
    // Open (waiting on staff) and answered (waiting on the client) requests; null without support.view.
    crmActor(req).then((actor) => getSupportStats(actor.permissions)),
  ]);

  success(res, {
    totalUsers,
    activeUsers,
    totalRoles,
    inventory: {
      totalProducts,
      totalWarehouses,
      /** Products at or below their reorder level. */
      lowStockItems,
      /** Active products with no units in stock. */
      outOfStockProducts,
      itemsInStock: stock.units,
      /** Sum of in-stock item prices, or null without inventory_reports.view. */
      stockValue: canSeeValue ? stock.value : null,
    },
    crm,
    erp,
    logistics,
    support,
  });
});

/** Super admin only (dashboard.system): users, logins, activity and counts. */
export const system = asyncHandler(async (_req: Request, res: Response) => {
  success(res, await getSystemDashboard());
});
