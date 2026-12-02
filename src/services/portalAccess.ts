import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";

/**
 * Which company a client user belongs to.
 *
 * A client user is linked to a company through the CRM contact whose
 * `userId` is that user (Contact.userId is unique). The portal company is
 * that contact's company. An archived contact, a contact without a
 * company, or an archived company means "not linked".
 *
 * This is the only place that works the link out. Every portal service
 * takes the resulting companyId as its first argument and filters by it;
 * no portal query ever uses a company id sent by the client.
 */

export const PORTAL_NOT_LINKED_MESSAGE = "Your account isn't linked to a company yet. Please contact us.";
export const PORTAL_NOT_LINKED_CODE = "PORTAL_NOT_LINKED";
export const PORTAL_CLIENTS_ONLY_MESSAGE = "The client portal is for client accounts";

/** The portal scope of one request, set by requirePortalCompany. */
export interface PortalContext {
  userId: number;
  contactId: number;
  companyId: number;
}

export interface PortalLink {
  contact: {
    id: number;
    firstName: string;
    lastName: string | null;
    phone: string | null;
    jobTitle: string | null;
  } | null;
  companyId: number | null;
}

/** The user's live linked contact and its live company id (null when not linked). */
export async function findPortalLink(userId: number): Promise<PortalLink> {
  const contact = await prisma.contact.findFirst({
    where: { userId, deletedAt: null },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      phone: true,
      jobTitle: true,
      companyId: true,
      company: { select: { deletedAt: true } },
    },
  });
  if (!contact) return { contact: null, companyId: null };

  const { companyId, company, ...rest } = contact;
  const linked = companyId !== null && companyId !== undefined && !company?.deletedAt;
  return { contact: rest, companyId: linked ? companyId : null };
}

/** The company a client user belongs to, or null when not linked. */
export async function ownCompanyId(userId: number): Promise<number | null> {
  return (await findPortalLink(userId)).companyId;
}

export function notLinkedError() {
  return new ApiError(403, PORTAL_NOT_LINKED_MESSAGE, { portal: [PORTAL_NOT_LINKED_CODE] });
}

/** Resolves the portal scope for a client user; 403 PORTAL_NOT_LINKED when there is none. */
export async function resolvePortalContext(userId: number): Promise<PortalContext> {
  const link = await findPortalLink(userId);
  if (!link.contact || link.companyId === null) throw notLinkedError();
  return { userId, contactId: link.contact.id, companyId: link.companyId };
}
