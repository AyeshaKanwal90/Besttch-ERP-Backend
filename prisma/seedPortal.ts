import { PrismaClient } from "@prisma/client";
import { prisma as appPrisma } from "../src/config/prisma";
import { createInvoice, createInvoiceFromOrder, issueInvoice, updateInvoice } from "../src/services/invoices.service";
import { markPaid } from "../src/services/payments.service";
import { nextNumber } from "../src/services/numbering.service";
import { addDays, todayDate } from "../src/utils/dates";

/**
 * Client portal demo data. Links two active client users to two demo
 * companies so the portal (and cross-company isolation) can be tried by
 * hand:
 *
 *   noah.williams@clientmail.com     -> Initech Solutions (his CRM contact)
 *   fatima.al.sayed@clientmail.com   -> Northwind Traders (a new contact)
 *
 * Makes sure Initech has a paid and an open invoice, then adds an
 * answered request from Noah (client message + staff reply) and an open
 * one from Fatima. Only runs while support_tickets is empty.
 */
export async function seedPortalDemo(prisma: PrismaClient) {
  if (await prisma.supportTicket.count()) {
    console.log("Support requests already exist; skipping the portal demo set.");
    return;
  }

  const user = (email: string) => prisma.user.findUnique({ where: { email }, select: { id: true, name: true } });
  const company = (name: string) => prisma.company.findFirst({ where: { name, deletedAt: null }, select: { id: true } });
  const [admin, diego, noah, fatima, initech, northwind] = await Promise.all([
    user("admin@besttech.com"),
    user("diego.fernandez@besttech.com"),
    user("noah.williams@clientmail.com"),
    user("fatima.al.sayed@clientmail.com"),
    company("Initech Solutions"),
    company("Northwind Traders"),
  ]);
  if (!admin || !diego || !noah || !fatima || !initech || !northwind) {
    console.log("Demo users or companies are missing; skipping the portal demo set.");
    return;
  }

  console.log("Seeding client portal demo data...");
  await prisma.user.updateMany({ where: { id: { in: [noah.id, fatima.id] } }, data: { status: "active" } });

  const noahContact = await linkContact(prisma, noah.id, initech.id, {
    email: "noah.williams@initech.example",
    firstName: "Noah",
    lastName: "Williams",
    jobTitle: "Office Manager",
  });
  const fatimaContact = await linkContact(prisma, fatima.id, northwind.id, {
    email: "fatima.al-sayed@northwind.example",
    firstName: "Fatima",
    lastName: "Al-Sayed",
    jobTitle: "Accounts Payable",
  });

  await ensureInvoices(prisma, initech.id, admin.id);

  const at = (offset: number, hour: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    date.setHours(hour, 0, 0, 0);
    return date;
  };

  await prisma.$transaction(async (tx) => {
    const asked = at(-3, 9);
    const answered = at(-2, 14);
    await tx.supportTicket.create({
      data: {
        ticketNumber: await nextNumber(tx, "REQ", asked.getFullYear()),
        subject: "Tracking for the spare docking station",
        status: "answered",
        companyId: initech.id,
        contactId: noahContact,
        createdById: noah.id,
        lastMessageAt: answered,
        createdAt: asked,
        messages: {
          create: [
            { body: "Hi, our spare docking station was due a few days ago. Is there any news on the delivery?", authorId: noah.id, createdAt: asked },
            { body: "Hi Noah, the parcel is held at customs for inspection. UPS expects to release it within two working days; we'll keep an eye on it.", authorId: diego.id, createdAt: answered },
          ],
        },
      },
    });

    const opened = at(-1, 11);
    await tx.supportTicket.create({
      data: {
        ticketNumber: await nextNumber(tx, "REQ", opened.getFullYear()),
        subject: "Copy of the network survey invoice",
        status: "open",
        companyId: northwind.id,
        contactId: fatimaContact,
        createdById: fatima.id,
        lastMessageAt: opened,
        createdAt: opened,
        messages: {
          create: [{ body: "Could you send us the network survey invoice again with our new PO number, NW-PO-5521?", authorId: fatima.id, createdAt: opened }],
        },
      },
    });
  });

  await appPrisma.$disconnect();
  console.log("  Noah Williams -> Initech Solutions, Fatima Al-Sayed -> Northwind Traders; 2 support requests (1 answered, 1 open)");
}

/** The user's contact at `companyId`: their current one, one matching the email, or a new one. */
async function linkContact(
  prisma: PrismaClient,
  userId: number,
  companyId: number,
  details: { email: string; firstName: string; lastName: string; jobTitle: string }
) {
  const linked = await prisma.contact.findFirst({ where: { userId, deletedAt: null }, select: { id: true, companyId: true } });
  if (linked?.companyId === companyId) return linked.id;
  if (linked) await prisma.contact.update({ where: { id: linked.id }, data: { userId: null } });

  const byEmail = await prisma.contact.findFirst({ where: { email: details.email, deletedAt: null, userId: null }, select: { id: true } });
  if (byEmail) {
    await prisma.contact.update({ where: { id: byEmail.id }, data: { userId, companyId } });
    return byEmail.id;
  }
  const created = await prisma.contact.create({ data: { ...details, companyId, userId, phone: "+1-555-0420" }, select: { id: true } });
  return created.id;
}

/** At least one paid and one open (sent/overdue) invoice for the company. */
async function ensureInvoices(prisma: PrismaClient, companyId: number, adminId: number) {
  const today = todayDate();
  const [paid, open] = await Promise.all([
    prisma.invoice.count({ where: { companyId, status: "paid" } }),
    prisma.invoice.count({ where: { companyId, status: { in: ["sent", "overdue"] } } }),
  ]);

  if (!paid) {
    const order = await prisma.order.findFirst({
      where: { companyId, status: { in: ["confirmed", "fulfilled"] }, invoices: { none: { status: { not: "cancelled" } } } },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    const invoice = order
      ? await createInvoiceFromOrder(order.id, adminId)
      : await createInvoice({ companyId, lines: [{ description: "Remote IT support (hours)", quantity: 3, unitPrice: 95 }] }, adminId);
    await updateInvoice(invoice.id, { issueDate: addDays(today, -12), dueDate: addDays(today, 18) });
    await issueInvoice(invoice.id, adminId);
    const paidAt = new Date();
    paidAt.setDate(paidAt.getDate() - 6);
    await markPaid(invoice.id, { method: "bank_transfer", paidAt, reference: "IN-TRF-3310" }, adminId);
  }

  if (!open) {
    const invoice = await createInvoice(
      { companyId, issueDate: addDays(today, -4), lines: [{ description: "Quarterly maintenance visit", quantity: 1, unitPrice: 450 }] },
      adminId
    );
    await issueInvoice(invoice.id, adminId);
  }
}
