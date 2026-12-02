import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { getRolePermissions } from "./permissions.service";
import { findPortalLink } from "./portalAccess";
import type { UpdatePortalMeInput } from "../validators/portal.validator";

/**
 * GET/PATCH /portal/me: the client's own account, their linked contact
 * and company, and what the portal may show them. Works before the
 * account is linked (company: null), so the portal can explain that.
 */

const companySelect = { id: true, name: true, email: true, phone: true, address: true, website: true } as const;

async function portalPermissions(roleName: string) {
  const granted = await getRolePermissions(roleName);
  return {
    invoices: granted.has("invoices.view.own"),
    downloadInvoices: granted.has("invoices.download.own"),
    orders: granted.has("orders.view.own"),
    shipments: granted.has("shipments.view.own"),
    support: granted.has("support.create.own"),
    account: granted.has("accounts.view.own"),
    profile: granted.has("profile.update.own"),
  };
}

export async function getPortalMe(userId: number, roleName: string) {
  const [user, link, permissions] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, name: true, email: true, phone: true } }),
    findPortalLink(userId),
    portalPermissions(roleName),
  ]);
  const company = link.companyId ? await prisma.company.findUnique({ where: { id: link.companyId }, select: companySelect }) : null;

  return {
    user,
    contact: link.contact
      ? {
          id: link.contact.id,
          firstName: link.contact.firstName,
          lastName: link.contact.lastName,
          phone: link.contact.phone,
          jobTitle: link.contact.jobTitle,
        }
      : null,
    company,
    permissions,
  };
}

/** Name and phone on the account; name, phone and job title on the linked contact. */
export async function updatePortalMe(userId: number, roleName: string, input: UpdatePortalMeInput) {
  const contactFields = Object.fromEntries(Object.entries(input.contact ?? {}).filter(([, value]) => value !== undefined));
  const link = await findPortalLink(userId);
  if (Object.keys(contactFields).length && !link.contact) {
    throw ApiError.unprocessable("Validation failed", { contact: ["Your account isn't linked to a contact yet"] });
  }

  const userFields = {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.phone !== undefined ? { phone: input.phone } : {}),
  };

  await prisma.$transaction(async (tx) => {
    if (Object.keys(userFields).length) await tx.user.update({ where: { id: userId }, data: userFields });
    if (Object.keys(contactFields).length && link.contact) {
      await tx.contact.update({ where: { id: link.contact.id }, data: contactFields });
    }
  });

  return getPortalMe(userId, roleName);
}
