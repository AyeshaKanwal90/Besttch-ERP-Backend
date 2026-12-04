import { prisma } from "../config/prisma";
import { getBusinessSettings } from "./settings.service";
import { getRolePermissions } from "./permissions.service";
import { getPortalBalance, recentPortalInvoices } from "./portalInvoices.service";
import { activePortalShipments, recentPortalOrders } from "./portalOrders.service";
import { openPortalTickets } from "./portalTickets.service";

/**
 * The client portal home page, for the caller's company. Each block is
 * null when the client's role lacks the permission behind it.
 */
export async function getPortalDashboard(companyId: number, roleName: string) {
  const granted = await getRolePermissions(roleName);
  const when = <T>(permission: string, load: () => Promise<T>) => (granted.has(permission) ? load() : Promise.resolve(null));

  const [company, balance, recentInvoices, activeShipments, recentOrders, openRequests] = await Promise.all([
    prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { id: true, name: true } }),
    when("accounts.view.own", () => getPortalBalance(companyId)),
    when("invoices.view.own", () => recentPortalInvoices(companyId)),
    when("shipments.view.own", () => activePortalShipments(companyId)),
    when("orders.view.own", () => recentPortalOrders(companyId)),
    when("support.create.own", () => openPortalTickets(companyId)),
  ]);

  return { company, currency: (await getBusinessSettings()).currency, balance, recentInvoices, activeShipments, recentOrders, openRequests };
}
