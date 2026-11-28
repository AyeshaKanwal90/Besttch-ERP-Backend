import { Prisma } from "@prisma/client";

/**
 * Selects and response shapes shared by the CRM services. Every list item
 * embeds the references it shows (owner, company, ...) so the UI never
 * needs a second request per row. References to archived records come
 * back as null: archived records disappear everywhere.
 */

export const userRefSelect = { id: true, name: true, email: true } as const;

const companyRefSelect = { select: { id: true, name: true, deletedAt: true } } as const;
const contactRefSelect = { select: { id: true, firstName: true, lastName: true, deletedAt: true } } as const;
const leadRefSelect = { select: { id: true, name: true, deletedAt: true } } as const;
const dealRefSelect = { select: { id: true, title: true, deletedAt: true } } as const;

type Live = { deletedAt: Date | null } | null;

function live<T extends Live>(ref: T): T | null {
  return ref && !ref.deletedAt ? ref : null;
}

export function fullName(contact: { firstName: string; lastName: string | null }) {
  return [contact.firstName, contact.lastName].filter(Boolean).join(" ");
}

export function companyRef(ref: { id: number; name: string; deletedAt: Date | null } | null) {
  const company = live(ref);
  return company ? { id: company.id, name: company.name } : null;
}

export function contactRef(ref: { id: number; firstName: string; lastName: string | null; deletedAt: Date | null } | null) {
  const contact = live(ref);
  return contact ? { id: contact.id, fullName: fullName(contact) } : null;
}

export function leadRef(ref: { id: number; name: string; deletedAt: Date | null } | null) {
  const lead = live(ref);
  return lead ? { id: lead.id, name: lead.name } : null;
}

export function dealRef(ref: { id: number; title: string; deletedAt: Date | null } | null) {
  const deal = live(ref);
  return deal ? { id: deal.id, title: deal.title } : null;
}

/** Adds money amounts without floating point drift. */
export function sumMoney(values: Array<number | Prisma.Decimal | null | undefined>) {
  const cents = values.reduce<number>((sum, value) => sum + Math.round(Number(value ?? 0) * 100), 0);
  return cents / 100;
}

export const OPEN_STAGES = ["new", "contacted", "qualified"] as const;
export const CLOSED_STAGES = ["won", "lost"] as const;

// ---------------------------------------------------------------- companies

export const companySelect = {
  id: true,
  name: true,
  industry: true,
  email: true,
  phone: true,
  address: true,
  website: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  owner: { select: userRefSelect },
  _count: { select: { contacts: { where: { deletedAt: null } }, deals: { where: { deletedAt: null } } } },
  deals: { where: { deletedAt: null, stage: { in: [...OPEN_STAGES] } }, select: { value: true } },
} satisfies Prisma.CompanySelect;

export type CompanyRow = Prisma.CompanyGetPayload<{ select: typeof companySelect }>;

export function formatCompany(row: CompanyRow) {
  const { _count, deals, ...data } = row;
  return {
    ...data,
    contactCount: _count.contacts,
    dealCount: _count.deals,
    openDealValue: sumMoney(deals.map((deal) => deal.value)),
  };
}

// ----------------------------------------------------------------- contacts

export const contactSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  jobTitle: true,
  notes: true,
  ownerId: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  company: companyRefSelect,
  owner: { select: userRefSelect },
  user: { select: userRefSelect },
  _count: {
    select: {
      deals: { where: { deletedAt: null } },
      tasks: { where: { deletedAt: null, status: "open" } },
    },
  },
} satisfies Prisma.ContactSelect;

export type ContactRow = Prisma.ContactGetPayload<{ select: typeof contactSelect }>;

export function formatContact(row: ContactRow) {
  return {
    id: row.id,
    firstName: row.firstName,
    lastName: row.lastName,
    fullName: fullName(row),
    email: row.email,
    phone: row.phone,
    jobTitle: row.jobTitle,
    notes: row.notes,
    company: companyRef(row.company),
    owner: row.owner,
    user: row.user,
    dealCount: row._count.deals,
    openTaskCount: row._count.tasks,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

// -------------------------------------------------------------------- leads

export const leadSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  companyName: true,
  service: true,
  message: true,
  source: true,
  status: true,
  notes: true,
  lostReason: true,
  assignedToId: true,
  convertedAt: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  assignedTo: { select: userRefSelect },
  convertedContact: contactRefSelect,
  convertedDeal: dealRefSelect,
} satisfies Prisma.LeadSelect;

export type LeadRow = Prisma.LeadGetPayload<{ select: typeof leadSelect }>;

export function formatLead(row: LeadRow) {
  const { assignedToId: _assignedToId, convertedContact, convertedDeal, ...data } = row;
  return {
    ...data,
    convertedContact: contactRef(convertedContact),
    convertedDeal: dealRef(convertedDeal),
  };
}

// -------------------------------------------------------------------- deals

export const dealSelect = {
  id: true,
  title: true,
  value: true,
  stage: true,
  position: true,
  expectedCloseDate: true,
  notes: true,
  lostReason: true,
  closedAt: true,
  assignedToId: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  company: companyRefSelect,
  contact: contactRefSelect,
  lead: leadRefSelect,
  assignedTo: { select: userRefSelect },
} satisfies Prisma.DealSelect;

export type DealRow = Prisma.DealGetPayload<{ select: typeof dealSelect }>;

export function formatDeal(row: DealRow) {
  return {
    id: row.id,
    title: row.title,
    value: Number(row.value),
    stage: row.stage,
    position: row.position,
    expectedCloseDate: row.expectedCloseDate,
    notes: row.notes,
    lostReason: row.lostReason,
    closedAt: row.closedAt,
    company: companyRef(row.company),
    contact: contactRef(row.contact),
    lead: leadRef(row.lead),
    assignedTo: row.assignedTo,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

// ------------------------------------------------------- tasks, activities

const linkSelect = {
  contact: contactRefSelect,
  company: companyRefSelect,
  lead: leadRefSelect,
  deal: dealRefSelect,
} as const;

type LinkRefs = {
  contact: { id: number; firstName: string; lastName: string | null; deletedAt: Date | null } | null;
  company: { id: number; name: string; deletedAt: Date | null } | null;
  lead: { id: number; name: string; deletedAt: Date | null } | null;
  deal: { id: number; title: string; deletedAt: Date | null } | null;
};

/** The one record a task or activity is attached to, if it is still live. */
export function recordLink(row: LinkRefs) {
  const contact = live(row.contact);
  if (contact) return { type: "contact" as const, id: contact.id, label: fullName(contact) };
  const company = live(row.company);
  if (company) return { type: "company" as const, id: company.id, label: company.name };
  const lead = live(row.lead);
  if (lead) return { type: "lead" as const, id: lead.id, label: lead.name };
  const deal = live(row.deal);
  if (deal) return { type: "deal" as const, id: deal.id, label: deal.title };
  return null;
}

export const taskSelect = {
  id: true,
  title: true,
  description: true,
  dueAt: true,
  status: true,
  priority: true,
  completedAt: true,
  assignedToId: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  assignedTo: { select: userRefSelect },
  createdBy: { select: userRefSelect },
  ...linkSelect,
} satisfies Prisma.TaskSelect;

export type TaskRow = Prisma.TaskGetPayload<{ select: typeof taskSelect }>;

export function formatTask(row: TaskRow, now = new Date()) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    dueAt: row.dueAt,
    status: row.status,
    priority: row.priority,
    completedAt: row.completedAt,
    overdue: row.status === "open" && row.dueAt !== null && row.dueAt < now,
    assignedTo: row.assignedTo,
    createdBy: row.createdBy,
    link: recordLink(row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export const activitySelect = {
  id: true,
  type: true,
  body: true,
  occurredAt: true,
  meta: true,
  createdAt: true,
  user: { select: userRefSelect },
  ...linkSelect,
} satisfies Prisma.ActivitySelect;

export type ActivityRow = Prisma.ActivityGetPayload<{ select: typeof activitySelect }>;

export function formatActivity(row: ActivityRow) {
  return {
    id: row.id,
    type: row.type,
    body: row.body,
    occurredAt: row.occurredAt,
    meta: row.meta,
    user: row.user,
    link: recordLink(row),
    createdAt: row.createdAt,
  };
}
