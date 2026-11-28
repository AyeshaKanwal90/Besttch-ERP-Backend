import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { companyScope, contactScope, CrmActor } from "./crmAccess";
import { contactSelect, dealSelect, formatContact, formatDeal, formatLead, leadSelect } from "./crmFormat";
import { logStatusChange } from "./crmActivities.service";
import { makeRoomAtTop } from "./crmDeals.service";
import { assertCanChangeLead, findVisibleLead } from "./crmLeads.service";

export interface ConvertLeadInput {
  contactId?: number;
  companyId?: number;
  createCompany?: boolean;
  createDeal: boolean;
  dealTitle?: string;
  dealValue?: number;
  expectedCloseDate?: Date | null;
}

function splitName(name: string) {
  const [firstName, ...rest] = name.trim().split(/\s+/);
  return { firstName, lastName: rest.length ? rest.join(" ") : null };
}

function alreadyConverted(): never {
  throw ApiError.conflict("This lead has already been converted");
}

/**
 * Turns a lead into a contact (new, or an existing one), a company (an
 * existing one, one with the same name, or a new one) and optionally a
 * deal in the `qualified` column. Runs in one transaction; the lead is
 * claimed with a conditional update first, so two concurrent converts
 * can't both succeed.
 */
export async function convertLead(actor: CrmActor, id: number, input: ConvertLeadInput) {
  const lead = await findVisibleLead(actor, id);
  assertCanChangeLead(actor, lead);

  if (lead.convertedAt) alreadyConverted();
  if (lead.status === "lost") {
    throw ApiError.unprocessable("A lost lead can't be converted", { status: ["Reopen the lead first"] });
  }

  const [existingContact, existingCompany] = await Promise.all([
    input.contactId
      ? prisma.contact.findFirst({
          where: { AND: [{ id: input.contactId }, contactScope(actor)] },
          select: { id: true, company: { select: { id: true, name: true, deletedAt: true } } },
        })
      : null,
    input.companyId
      ? prisma.company.findFirst({ where: { AND: [{ id: input.companyId }, companyScope(actor)] }, select: { id: true, name: true } })
      : null,
  ]);
  if (input.contactId && !existingContact) {
    throw ApiError.unprocessable("Validation failed", { contactId: ["Contact does not exist"] });
  }
  if (input.companyId && !existingCompany) {
    throw ApiError.unprocessable("Validation failed", { companyId: ["Company does not exist"] });
  }

  // New records belong to whoever works the lead.
  const ownerId = lead.assignedToId ?? actor.id;
  const status = lead.status === "new" || lead.status === "contacted" ? "qualified" : lead.status;

  const result = await prisma.$transaction(async (tx) => {
    const claimed = await tx.lead.updateMany({
      where: { id, convertedAt: null, deletedAt: null, status: { not: "lost" } },
      data: { convertedAt: new Date(), status },
    });
    if (claimed.count === 0) alreadyConverted();

    let company: { id: number; name: string } | null = existingCompany;
    if (!company && existingContact?.company && !existingContact.company.deletedAt) {
      company = { id: existingContact.company.id, name: existingContact.company.name };
    }
    const createCompany = input.createCompany ?? true;
    if (!company && createCompany && lead.companyName) {
      company =
        (await tx.company.findFirst({
          where: { name: { equals: lead.companyName, mode: "insensitive" }, deletedAt: null },
          select: { id: true, name: true },
          orderBy: { id: "asc" },
        })) ?? (await tx.company.create({ data: { name: lead.companyName, ownerId }, select: { id: true, name: true } }));
    }

    let contactId: number;
    if (existingContact) {
      contactId = existingContact.id;
      if (company && !existingContact.company) {
        await tx.contact.update({ where: { id: contactId }, data: { companyId: company.id } });
      }
    } else {
      const contact = await tx.contact.create({
        data: {
          ...splitName(lead.name),
          email: lead.email,
          phone: lead.phone,
          companyId: company?.id ?? null,
          ownerId,
        },
        select: { id: true },
      });
      contactId = contact.id;
    }

    let dealId: number | null = null;
    if (input.createDeal) {
      await makeRoomAtTop(tx, "qualified");
      const deal = await tx.deal.create({
        data: {
          title: input.dealTitle ?? `${lead.companyName || lead.name} - ${lead.service || "New deal"}`,
          value: input.dealValue ?? 0,
          expectedCloseDate: input.expectedCloseDate ?? null,
          stage: "qualified",
          position: 0,
          companyId: company?.id ?? null,
          contactId,
          leadId: id,
          assignedToId: ownerId,
        },
        select: { id: true },
      });
      dealId = deal.id;
    }

    await tx.lead.update({ where: { id }, data: { convertedContactId: contactId, convertedDealId: dealId } });
    if (status !== lead.status) {
      await logStatusChange(tx, { leadId: id }, { from: lead.status, to: status, userId: actor.id });
    }

    return { contactId, company, dealId };
  });

  const [updatedLead, contact, deal] = await Promise.all([
    prisma.lead.findUniqueOrThrow({ where: { id }, select: leadSelect }),
    prisma.contact.findUniqueOrThrow({ where: { id: result.contactId }, select: contactSelect }),
    result.dealId ? prisma.deal.findUniqueOrThrow({ where: { id: result.dealId }, select: dealSelect }) : null,
  ]);

  return {
    lead: formatLead(updatedLead),
    contact: formatContact(contact),
    company: result.company,
    deal: deal ? formatDeal(deal) : null,
  };
}
