import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { auditCrmPermanentDelete } from "./audit.service";
import {
  assertAssignableUser,
  companyScope,
  contactScope,
  CrmActor,
  dealScope,
  notFound,
  pageMeta,
} from "./crmAccess";
import { companySelect, contactSelect, dealSelect, formatCompany, formatContact, formatDeal } from "./crmFormat";
import { listCompanyPortalUsers } from "./crmPortalUsers.service";

export interface CompanyInput {
  name: string;
  industry?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  website?: string | null;
  notes?: string | null;
  ownerId?: number | null;
}

export interface ListCompaniesParams {
  search?: string;
  industry?: string;
  ownerId?: number;
  archived: boolean;
  sort: "name" | "createdAt";
  direction?: "asc" | "desc";
  page: number;
  perPage: number;
}

export async function listCompanies(actor: CrmActor, params: ListCompaniesParams) {
  const where: Prisma.CompanyWhereInput = {
    AND: [
      companyScope(actor, { archived: params.archived }),
      params.search
        ? {
            OR: [
              { name: { contains: params.search, mode: "insensitive" } },
              { email: { contains: params.search, mode: "insensitive" } },
              { industry: { contains: params.search, mode: "insensitive" } },
            ],
          }
        : {},
      params.industry ? { industry: { equals: params.industry, mode: "insensitive" } } : {},
      params.ownerId ? { ownerId: params.ownerId } : {},
    ],
  };

  const direction = params.direction ?? (params.sort === "name" ? "asc" : "desc");

  const [total, rows] = await Promise.all([
    prisma.company.count({ where }),
    prisma.company.findMany({
      where,
      select: companySelect,
      orderBy: [{ [params.sort]: direction }, { id: direction }],
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);

  return { companies: rows.map(formatCompany), meta: pageMeta(params.page, params.perPage, total) };
}

async function findVisible(actor: CrmActor, id: number) {
  const company = await prisma.company.findFirst({ where: { AND: [{ id }, companyScope(actor)] }, select: companySelect });
  if (!company) notFound("Company");
  return company;
}

/** The company with the contacts and deals the caller can see. */
export async function getCompany(actor: CrmActor, id: number) {
  const company = await findVisible(actor, id);

  const [contacts, deals, portalUsers] = await Promise.all([
    prisma.contact.findMany({
      where: { AND: [{ companyId: id }, contactScope(actor)] },
      select: contactSelect,
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    }),
    prisma.deal.findMany({
      where: { AND: [{ companyId: id }, dealScope(actor)] },
      select: dealSelect,
      orderBy: [{ createdAt: "desc" }],
    }),
    listCompanyPortalUsers(id),
  ]);

  return {
    ...formatCompany(company),
    contacts: contacts.map(formatContact),
    deals: deals.map(formatDeal),
    portalUsers,
  };
}

export async function createCompany(input: CompanyInput) {
  await assertAssignableUser(input.ownerId, "ownerId");
  const company = await prisma.company.create({ data: input, select: companySelect });
  return formatCompany(company);
}

export async function updateCompany(actor: CrmActor, id: number, input: Partial<CompanyInput>) {
  await findVisible(actor, id);
  await assertAssignableUser(input.ownerId, "ownerId");
  const company = await prisma.company.update({ where: { id }, data: input, select: companySelect });
  return formatCompany(company);
}

/**
 * Archives the company, or with `permanent` removes it (archived ones
 * too). Either way it must not have live contacts or deals.
 */
export async function deleteCompany(actor: CrmActor, id: number, options: { permanent: boolean }) {
  const company = await prisma.company.findFirst({
    where: { AND: [{ id }, companyScope(actor, { includeArchived: options.permanent })] },
    select: {
      id: true,
      name: true,
      _count: { select: { contacts: { where: { deletedAt: null } }, deals: { where: { deletedAt: null } } } },
    },
  });
  if (!company) notFound("Company");

  if (company._count.contacts > 0 || company._count.deals > 0) {
    throw ApiError.unprocessable("Company still has contacts or deals", {
      company: ["Move or archive its contacts and deals first"],
    });
  }

  if (options.permanent) {
    await prisma.company.delete({ where: { id } });
    await auditCrmPermanentDelete(prisma, "company", id, company.name);
  } else {
    await prisma.company.update({ where: { id }, data: { deletedAt: new Date() } });
  }
}

export async function restoreCompany(actor: CrmActor, id: number) {
  const archived = await prisma.company.findFirst({
    where: { AND: [{ id }, companyScope(actor, { archived: true })] },
    select: { id: true },
  });
  if (!archived) notFound("Company");

  const company = await prisma.company.update({ where: { id }, data: { deletedAt: null }, select: companySelect });
  return formatCompany(company);
}
