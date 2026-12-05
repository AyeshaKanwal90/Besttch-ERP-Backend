import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";
import { prisma } from "../config/prisma";
import { ROLES } from "../constants/roles";
import { ApiError } from "../utils/ApiError";
import { audit, AuditAction } from "./audit.service";
import { notFound } from "./crmAccess";
import { contactSelect, formatContact, fullName, userRefSelect } from "./crmFormat";
import { sendMail } from "./mail.service";
import { INVITE_TOKEN_TTL_MS, issuePasswordLink } from "./passwordReset.service";
import { getBusinessSettings, getSystemSettings } from "./settings.service";

/**
 * Client portal logins, managed from a CRM contact. A client user belongs
 * to the company of the contact whose userId is that user (see
 * portalAccess). Linking needs the contact to have a company; unlinking
 * leaves the user account in place (it is managed on the Users page).
 */

/** `userId` links that user; without it, `invite` creates (or finds) the user by email. */
export interface LinkPortalUserInput {
  userId?: number | null;
  invite?: boolean;
  email?: string | null;
  name?: string | null;
}

function invalid(field: string, message: string): never {
  throw ApiError.unprocessable("Validation failed", { [field]: [message] });
}

async function findContact(id: number) {
  const contact = await prisma.contact.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, firstName: true, lastName: true, email: true, phone: true, userId: true, company: { select: { id: true, name: true, deletedAt: true } } },
  });
  if (!contact) notFound("Contact");
  return contact;
}

/** An active client user that isn't linked to another contact. */
async function assertLinkable(userId: number, contactId: number) {
  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    select: { id: true, status: true, role: { select: { name: true } }, contact: { select: { id: true } } },
  });
  if (!user) invalid("userId", "User does not exist");
  if (user.role.name !== ROLES.CLIENT) invalid("userId", "Only client users can log in to the portal");
  if (user.status !== "active") invalid("userId", "This user is inactive. Activate it on the Users page first");
  if (user.contact && user.contact.id !== contactId) invalid("userId", "This user is already linked to another contact");
  return user;
}

/** The existing user for an invite email (linked as is), or a new client user. */
async function userForInvite(contact: Awaited<ReturnType<typeof findContact>>, input: { email?: string | null; name?: string | null }) {
  const email = (input.email || contact.email || "").trim().toLowerCase();
  if (!email) invalid("email", "Enter an email address: this contact has none");

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, deletedAt: true, status: true, role: { select: { name: true } }, contact: { select: { id: true } } },
  });
  if (existing) {
    if (existing.deletedAt) invalid("email", "This email belongs to an archived user");
    if (existing.role.name !== ROLES.CLIENT) invalid("email", "This email belongs to a staff or admin account");
    await assertLinkable(existing.id, contact.id);
    return existing.id;
  }

  const clientRole = await prisma.role.findUnique({ where: { name: ROLES.CLIENT }, select: { id: true } });
  if (!clientRole) throw new Error("The client role is missing");

  // Unusable until the invitation link sets a real password.
  const password = await bcrypt.hash(randomBytes(32).toString("hex"), 10);
  const user = await prisma.user.create({
    data: {
      name: (input.name || fullName(contact)).trim().slice(0, 150),
      email,
      password,
      roleId: clientRole.id,
      phone: contact.phone,
      status: "active",
    },
    select: { id: true },
  });
  return user.id;
}

/** The system setting portalInvitesEnabled can turn invitations off. */
async function assertInvitesEnabled() {
  const { portalInvitesEnabled } = await getSystemSettings();
  if (!portalInvitesEnabled) throw ApiError.unprocessable("Portal invitations are turned off");
}

async function auditPortal(action: AuditAction, contact: { id: number; firstName: string; lastName: string | null }, userId: number) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } }).catch(() => null);
  const email = user?.email ?? null;
  const verb = { "portal.invited": "Invited", "portal.linked": "Linked", "portal.unlinked": "Unlinked", "portal.invite_resent": "Resent the invitation to" }[action as string] ?? action;
  await audit(prisma, undefined, {
    action,
    entityType: "contact",
    entityId: contact.id,
    summary: `${verb} portal user ${email ?? `#${userId}`} ${action === "portal.unlinked" ? "from" : "for"} ${fullName(contact)}`,
    meta: { contactId: contact.id, userId, email },
  });
}

async function sendInvitation(userId: number, companyName: string) {
  const [user, business] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, name: true, email: true } }),
    getBusinessSettings(),
  ]);
  // invite=1 makes the reset page say "Set your password"; the token works the same.
  const link = `${await issuePasswordLink(user.id, INVITE_TOKEN_TTL_MS)}&invite=1`;

  try {
    await sendMail({
      to: user.email,
      subject: `You're invited to the ${business.companyName} client portal`,
      text: [
        `Hi ${user.name},`,
        "",
        `You've been given access to the ${business.companyName} client portal for ${companyName}. There you can see your invoices, orders and shipments, and send us requests.`,
        "",
        "Use the link below to choose your password:",
        "",
        link,
        "",
        `Then log in with this email address: ${user.email}`,
        "The link expires in 72 hours and can only be used once. If it has expired, ask us to resend the invitation.",
      ].join("\n"),
    });
  } catch (err) {
    console.error("Failed to send the portal invitation email:", err);
  }
}

async function contactResponse(id: number) {
  const contact = await prisma.contact.findUniqueOrThrow({ where: { id }, select: contactSelect });
  return formatContact(contact);
}

/** Links an existing client user, or creates one (`invite`), and optionally emails the invitation. */
export async function linkPortalUser(contactId: number, input: LinkPortalUserInput) {
  const contact = await findContact(contactId);
  const company = contact.company && !contact.company.deletedAt ? contact.company : null;
  if (!company) {
    throw ApiError.unprocessable("Add this contact to a company first", { companyId: ["The contact must belong to a company"] });
  }

  // Checked before anything is created, so a refused invite leaves no stray user.
  if (input.invite) await assertInvitesEnabled();
  if (contact.userId) {
    const linked = await prisma.user.findUnique({ where: { id: contact.userId }, select: { email: true } });
    const same = input.userId ? input.userId === contact.userId : !input.email || input.email.trim().toLowerCase() === linked?.email;
    if (!same) throw ApiError.conflict("This contact already has a portal user. Unlink it first.");
  }

  const userId =
    input.userId
      ? (await assertLinkable(input.userId, contact.id)).id
      : contact.userId
        ? (await assertLinkable(contact.userId, contact.id)).id
        : await userForInvite(contact, input);

  if (contact.userId !== userId) {
    await prisma.contact.update({ where: { id: contact.id }, data: { userId } });
  }
  if (input.invite) await sendInvitation(userId, company.name);
  if (input.invite) await auditPortal("portal.invited", contact, userId);
  else if (contact.userId !== userId) await auditPortal("portal.linked", contact, userId);

  return contactResponse(contact.id);
}

export async function resendInvitation(contactId: number) {
  const contact = await findContact(contactId);
  if (!contact.userId) throw ApiError.unprocessable("This contact has no portal user");
  if (!contact.company || contact.company.deletedAt) {
    throw ApiError.unprocessable("Add this contact to a company first", { companyId: ["The contact must belong to a company"] });
  }
  await assertLinkable(contact.userId, contact.id);
  await assertInvitesEnabled();
  await sendInvitation(contact.userId, contact.company.name);
  await auditPortal("portal.invite_resent", contact, contact.userId);
  return contactResponse(contact.id);
}

/** Removes the link only; the user account stays. */
export async function unlinkPortalUser(contactId: number) {
  const contact = await findContact(contactId);
  if (contact.userId) {
    await prisma.contact.update({ where: { id: contact.id }, data: { userId: null } });
    await auditPortal("portal.unlinked", contact, contact.userId);
  }
  return contactResponse(contact.id);
}

/** Active client users not linked to any contact. */
export async function listAvailablePortalUsers() {
  return prisma.user.findMany({
    where: { deletedAt: null, status: "active", role: { name: ROLES.CLIENT }, contact: { is: null } },
    select: userRefSelect,
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
}

/** The company's contacts that have a portal login (CompanyDetail.portalUsers). */
export async function listCompanyPortalUsers(companyId: number) {
  const contacts = await prisma.contact.findMany({
    where: { companyId, deletedAt: null, userId: { not: null } },
    select: { id: true, firstName: true, lastName: true, user: { select: { ...userRefSelect, lastLoginAt: true } } },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }, { id: "asc" }],
  });
  return contacts
    .filter((contact) => contact.user)
    .map(({ user, ...contact }) => ({
      contactId: contact.id,
      contactName: fullName(contact),
      user: { id: user!.id, name: user!.name, email: user!.email },
      lastLoginAt: user!.lastLoginAt,
    }));
}
