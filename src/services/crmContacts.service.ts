import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ROLES } from "../constants/roles";
import { ApiError } from "../utils/ApiError";
import { auditCrmPermanentDelete } from "./audit.service";
import { assertAssignableUser, can, contactScope, CrmActor, dealScope, notFound, pageMeta } from "./crmAccess";
import { contactSelect, dealSelect, formatContact, formatDeal } from "./crmFormat";

export interface ContactInput {
  firstName: string;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  jobTitle?: string | null;
  companyId?: number | null;
  ownerId?: number | null;
  notes?: string | null;
  userId?: number | null;
}

export interface ListContactsParams {
  search?: string;
  companyId?: number;
  ownerId?: number;
  archived: boolean;
  sort: "name" | "createdAt";
  direction?: "asc" | "desc";
  page: number;
  perPage: number;
}

export async function listContacts(actor: CrmActor, params: ListContactsParams) {
  const search = params.search;
  const where: Prisma.ContactWhereInput = {
    AND: [
      contactScope(actor, { archived: params.archived }),
      search
        ? {
            OR: [
              { firstName: { contains: search, mode: "insensitive" } },
              { lastName: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
              { phone: { contains: search, mode: "insensitive" } },
              { company: { name: { contains: search, mode: "insensitive" } } },
            ],
          }
        : {},
      params.companyId ? { companyId: params.companyId } : {},
      params.ownerId ? { ownerId: params.ownerId } : {},
    ],
  };

  const direction = params.direction ?? (params.sort === "name" ? "asc" : "desc");
  const orderBy: Prisma.ContactOrderByWithRelationInput[] =
    params.sort === "name"
      ? [{ firstName: direction }, { lastName: direction }, { id: direction }]
      : [{ createdAt: direction }, { id: direction }];

  const [total, rows] = await Promise.all([
    prisma.contact.count({ where }),
    prisma.contact.findMany({
      where,
      select: contactSelect,
      orderBy,
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);

  return { contacts: rows.map(formatContact), meta: pageMeta(params.page, params.perPage, total) };
}

export async function findVisibleContact(actor: CrmActor, id: number) {
  const contact = await prisma.contact.findFirst({ where: { AND: [{ id }, contactScope(actor)] }, select: contactSelect });
  if (!contact) notFound("Contact");
  return contact;
}

export async function getContact(actor: CrmActor, id: number) {
  const contact = await findVisibleContact(actor, id);

  const [deals, lead] = await Promise.all([
    prisma.deal.findMany({
      where: { AND: [{ contactId: id }, dealScope(actor)] },
      select: dealSelect,
      orderBy: [{ createdAt: "desc" }],
    }),
    prisma.lead.findFirst({
      where: { convertedContactId: id, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { convertedAt: "asc" },
    }),
  ]);

  return { ...formatContact(contact), deals: deals.map(formatDeal), convertedFromLead: lead ?? null };
}

async function assertCompanyExists(companyId: number | null | undefined) {
  if (!companyId) return;
  const company = await prisma.company.findFirst({ where: { id: companyId, deletedAt: null }, select: { id: true } });
  if (!company) throw ApiError.unprocessable("Validation failed", { companyId: ["Company does not exist"] });
}

/** A contact's portal login must be a client user not linked to another contact. */
async function assertPortalUser(userId: number | null | undefined, contactId?: number) {
  if (!userId) return;
  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null, role: { name: ROLES.CLIENT } },
    select: { id: true, contact: { select: { id: true } } },
  });
  if (!user) throw ApiError.unprocessable("Validation failed", { userId: ["Choose a client user"] });
  if (user.contact && user.contact.id !== contactId) {
    throw ApiError.unprocessable("Validation failed", { userId: ["This user is already linked to another contact"] });
  }
}

export async function createContact(input: ContactInput) {
  await Promise.all([
    assertCompanyExists(input.companyId),
    assertAssignableUser(input.ownerId, "ownerId"),
    assertPortalUser(input.userId),
  ]);
  const contact = await prisma.contact.create({ data: input, select: contactSelect });
  return formatContact(contact);
}

/**
 * crm.contacts.manage edits anything. crm.contacts.manage.assigned only
 * edits the notes of the caller's own contacts.
 */
export async function updateContact(actor: CrmActor, id: number, input: Partial<ContactInput>) {
  const existing = await findVisibleContact(actor, id);

  if (!can(actor, "crm.contacts.manage")) {
    if (!can(actor, "crm.contacts.manage.assigned") || existing.ownerId !== actor.id) {
      throw ApiError.forbidden("You do not have permission to edit this contact");
    }
    const fields = Object.keys(input).filter((key) => input[key as keyof ContactInput] !== undefined);
    if (fields.some((field) => field !== "notes")) {
      throw ApiError.forbidden("You can only edit the notes of your contacts");
    }
  }

  await Promise.all([
    assertCompanyExists(input.companyId),
    assertAssignableUser(input.ownerId, "ownerId"),
    assertPortalUser(input.userId, id),
  ]);
  const contact = await prisma.contact.update({ where: { id }, data: input, select: contactSelect });
  return formatContact(contact);
}

/** Archives the contact, or removes it for good. Refused while live deals use it. */
export async function deleteContact(actor: CrmActor, id: number, options: { permanent: boolean }) {
  const contact = await prisma.contact.findFirst({
    where: { AND: [{ id }, contactScope(actor, { includeArchived: options.permanent })] },
    select: { id: true, firstName: true, lastName: true, _count: { select: { deals: { where: { deletedAt: null } } } } },
  });
  if (!contact) notFound("Contact");

  if (contact._count.deals > 0) {
    throw ApiError.unprocessable("Contact still has deals", { contact: ["Move or archive its deals first"] });
  }

  if (options.permanent) {
    await prisma.contact.delete({ where: { id } });
    await auditCrmPermanentDelete(prisma, "contact", id, [contact.firstName, contact.lastName].filter(Boolean).join(" "));
  } else {
    await prisma.contact.update({ where: { id }, data: { deletedAt: new Date() } });
  }
}

export async function restoreContact(actor: CrmActor, id: number) {
  const archived = await prisma.contact.findFirst({
    where: { AND: [{ id }, contactScope(actor, { archived: true })] },
    select: { id: true },
  });
  if (!archived) notFound("Contact");

  const contact = await prisma.contact.update({ where: { id }, data: { deletedAt: null }, select: contactSelect });
  return formatContact(contact);
}
