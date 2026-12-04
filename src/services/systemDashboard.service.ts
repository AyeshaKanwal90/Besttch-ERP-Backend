import { prisma } from "../config/prisma";
import { getRecentActivity } from "./systemActivity.service";

/**
 * The super admin system dashboard: users per role, recent login
 * attempts, failed logins in the last 24 hours, the activity feed and
 * record counts.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_LOGINS = 15;

export async function getUsersByRole() {
  const [roles, groups] = await Promise.all([
    prisma.role.findMany({ select: { id: true, name: true }, orderBy: { id: "asc" } }),
    prisma.user.groupBy({ by: ["roleId", "status"], where: { deletedAt: null }, _count: { _all: true } }),
  ]);
  return roles.map((role) => {
    const count = (status: string) => groups.find((g) => g.roleId === role.id && g.status === status)?._count._all ?? 0;
    const active = count("active");
    const inactive = count("inactive");
    return { role: role.name, total: active + inactive, active, inactive };
  });
}

export async function getRecentLogins(take = RECENT_LOGINS) {
  const rows = await prisma.loginEvent.findMany({
    select: {
      email: true,
      success: true,
      ip: true,
      at: true,
      user: { select: { id: true, name: true, email: true, role: { select: { name: true } } } },
    },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    take,
  });
  return rows.map(({ user, ...row }) => ({
    user: user ? { id: user.id, name: user.name, email: user.email, role: user.role.name } : null,
    ...row,
  }));
}

export async function getSystemDashboard(now = new Date()) {
  const [usersByRole, recentLogins, failedLoginsLast24h, activity, users, companies, products, orders, invoices, shipments, openTickets] =
    await Promise.all([
      getUsersByRole(),
      getRecentLogins(),
      prisma.loginEvent.count({ where: { success: false, at: { gte: new Date(now.getTime() - DAY_MS) } } }),
      getRecentActivity(),
      prisma.user.count({ where: { deletedAt: null } }),
      prisma.company.count({ where: { deletedAt: null } }),
      prisma.product.count({ where: { deletedAt: null } }),
      prisma.order.count(),
      prisma.invoice.count(),
      prisma.shipment.count(),
      // Not closed: waiting on staff (open) or on the client (answered).
      prisma.supportTicket.count({ where: { status: { not: "closed" } } }),
    ]);

  return {
    usersByRole,
    recentLogins,
    failedLoginsLast24h,
    activity,
    counts: { users, companies, products, orders, invoices, shipments, openTickets },
  };
}
