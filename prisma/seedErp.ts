import { PrismaClient } from "@prisma/client";
import { prisma as appPrisma } from "../src/config/prisma";
import { addDays, todayDate } from "../src/utils/dates";
import { cancelOrder, confirmOrder, createOrder, fulfilOrder } from "../src/services/orders.service";
import { createInvoice, createInvoiceFromOrder, issueInvoice, updateInvoice } from "../src/services/invoices.service";
import { cancelInvoice, markPaid, recordPayment } from "../src/services/payments.service";
import { getBusinessSettings, updateBusinessSettings } from "../src/services/settings.service";
import { markOverdueInvoices } from "../src/jobs/overdueInvoices";

/**
 * ERP demo data, built with the real services so numbering, stock
 * movements and invoice history are genuine: 5 orders (2 fulfilled, 1
 * confirmed, 1 draft, 1 cancelled) and 6 invoices (paid, part-paid, sent,
 * overdue, draft, cancelled) with payments over the last four months.
 * Event dates are then moved into the past so the timeline reads
 * naturally. Fulfilled orders keep every product above its reorder level.
 * Only runs while orders and invoices are both empty.
 */
export async function seedErpDemo(prisma: PrismaClient) {
  const [orders, invoices] = await Promise.all([prisma.order.count(), prisma.invoice.count()]);
  if (orders || invoices) {
    console.log("Orders or invoices already exist; skipping the ERP demo set.");
    return;
  }

  const userId = async (email: string) => (await prisma.user.findUnique({ where: { email }, select: { id: true } }))?.id;
  const companyId = async (name: string) => (await prisma.company.findFirst({ where: { name, deletedAt: null }, select: { id: true } }))?.id;
  const contactId = async (email: string) => (await prisma.contact.findFirst({ where: { email, deletedAt: null }, select: { id: true } }))?.id;
  const productId = async (sku: string) => (await prisma.product.findUnique({ where: { sku }, select: { id: true } }))?.id;

  const ids = {
    admin: await userId("admin@besttech.com"),
    northwind: await companyId("Northwind Traders"),
    globex: await companyId("Globex Logistics"),
    initech: await companyId("Initech Solutions"),
    maria: await contactId("maria.lopez@northwind.example"),
    james: await contactId("james.turner@northwind.example"),
    hannah: await contactId("hannah.becker@globex.example"),
    omar: await contactId("omar.haddad@globex.example"),
    chloe: await contactId("chloe.martin@initech.example"),
    noah: await contactId("noah.williams@initech.example"),
    dell: await productId("LAP-DL5440"),
    thinkpad: await productId("LAP-TPE14"),
    hp: await productId("DSK-HP400"),
    mouse: await productId("ACC-MXM3S"),
    dock: await productId("ACC-DOCK"),
  };
  const main = await prisma.warehouse.findUnique({ where: { code: "MAIN" }, select: { id: true } });
  const missing = Object.entries(ids).filter(([, id]) => !id).map(([key]) => key);
  if (missing.length || !main) {
    console.log(`Inventory or CRM demo records are missing (${missing.join(", ") || "MAIN warehouse"}); skipping the ERP demo set.`);
    return;
  }
  const id = ids as Record<keyof typeof ids, number>;
  // Diego fulfils the first order when the demo staff exist (SEED_DEMO_USERS).
  const fulfiller = (await userId("diego.fernandez@besttech.com")) ?? id.admin;

  console.log("Seeding ERP demo data...");

  if (!(await prisma.setting.findUnique({ where: { key: "business" } }))) {
    await updateBusinessSettings(
      {
        taxRate: 8.25,
        paymentTermsDays: 30,
        companyAddress: "12 Industrial Park Road, Springfield",
        companyEmail: "billing@besttech.com",
        companyPhone: "+1-555-0100",
      },
      id.admin
    );
  }
  const { paymentTermsDays } = await getBusinessSettings();

  const today = todayDate();
  const day = (offset: number) => addDays(today, offset);
  // A moment in server time, `offset` days from today.
  const at = (offset: number, hour = 10) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    date.setHours(hour, 0, 0, 0);
    return date;
  };

  // Orders --------------------------------------------------------------
  const o1 = await createOrder({ companyId: id.northwind, contactId: id.maria, notes: "Laptop refresh, first batch", lines: [{ productId: id.dell, quantity: 2 }, { productId: id.mouse, quantity: 2 }] }, id.admin);
  await confirmOrder(o1.id);
  await fulfilOrder(o1.id, { warehouseId: main.id, userId: fulfiller });

  const o2 = await createOrder({ companyId: id.initech, contactId: id.chloe, lines: [{ productId: id.hp, quantity: 1 }, { productId: id.dock, quantity: 2 }] }, id.admin);
  await confirmOrder(o2.id);
  await fulfilOrder(o2.id, { userId: id.admin });

  const o3 = await createOrder({ companyId: id.globex, contactId: id.hannah, notes: "Deliver to the Shelbyville depot", lines: [{ productId: id.thinkpad, quantity: 1 }, { productId: id.mouse, quantity: 2 }] }, id.admin);
  await confirmOrder(o3.id);

  const o4 = await createOrder({ companyId: id.northwind, contactId: id.james, notes: "Docking station for the IT office", lines: [{ productId: id.dock, quantity: 1 }] }, id.admin);

  const o5 = await createOrder({ companyId: id.globex, contactId: id.omar, lines: [{ productId: id.dell, quantity: 1 }] }, id.admin);
  await confirmOrder(o5.id);
  await cancelOrder(o5.id, "Customer postponed the purchase");

  // Invoices, issued in date order so the numbers follow the dates --------
  const paidInvoice = await createInvoiceFromOrder(o1.id, id.admin);
  await updateInvoice(paidInvoice.id, { issueDate: day(-120), dueDate: day(-120 + paymentTermsDays) });
  await issueInvoice(paidInvoice.id, id.admin);
  await recordPayment(paidInvoice.id, { amount: 1500, method: "bank_transfer", paidAt: at(-110), reference: "NW-TRF-2041" }, id.admin);
  await markPaid(paidInvoice.id, { method: "bank_transfer", paidAt: at(-85), reference: "NW-TRF-2093" }, id.admin);

  const overdueInvoice = await createInvoice(
    {
      companyId: id.northwind,
      contactId: id.james,
      issueDate: day(-50),
      dueDate: day(-20),
      notes: "Network survey ahead of the switch upgrade.",
      lines: [
        { description: "On-site network survey (hours)", quantity: 6, unitPrice: 95 },
        { description: "Cabling and patch materials", quantity: 1, unitPrice: 240 },
      ],
    },
    id.admin
  );
  await issueInvoice(overdueInvoice.id, id.admin);

  const partInvoice = await createInvoiceFromOrder(o2.id, id.admin);
  await updateInvoice(partInvoice.id, { issueDate: day(-40), dueDate: day(20) });
  await issueInvoice(partInvoice.id, id.admin);
  await recordPayment(partInvoice.id, { amount: 600, method: "card", paidAt: at(-30), reference: "CARD-7781" }, id.admin);
  await recordPayment(partInvoice.id, { amount: 300, method: "check", paidAt: at(-5), reference: "CHK-1042" }, id.admin);

  const cancelledInvoice = await createInvoice(
    { companyId: id.globex, contactId: id.omar, issueDate: day(-15), lines: [{ description: "Annual support contract", quantity: 1, unitPrice: 4800 }] },
    id.admin
  );
  await issueInvoice(cancelledInvoice.id, id.admin);
  await cancelInvoice(cancelledInvoice.id, "Raised in error; replaced by a quote", id.admin);

  const sentInvoice = await createInvoiceFromOrder(o3.id, id.admin);
  await updateInvoice(sentInvoice.id, { issueDate: day(-5), dueDate: day(-5 + paymentTermsDays) });
  await issueInvoice(sentInvoice.id, id.admin);

  const draftInvoice = await createInvoice(
    { companyId: id.initech, contactId: id.noah, notes: "Waiting for the signed quote.", lines: [{ description: "Cloud backup setup", quantity: 1, unitPrice: 3000 }] },
    id.admin
  );

  // The nightly job stores the overdue status and its history row.
  await markOverdueInvoices();

  // Move events into the past ---------------------------------------------
  const orderDates: [number, number, number | null, number | null][] = [
    [o1.id, -125, -124, -122],
    [o2.id, -45, -44, -42],
    [o3.id, -7, -6, null],
    [o4.id, -2, null, null],
    [o5.id, -20, -19, null],
  ];
  for (const [orderId, created, confirmed, fulfilled] of orderDates) {
    await prisma.order.update({
      where: { id: orderId },
      data: {
        createdAt: at(created, 9),
        ...(confirmed !== null ? { confirmedAt: at(confirmed, 11) } : {}),
        ...(fulfilled !== null ? { fulfilledAt: at(fulfilled, 15) } : {}),
        ...(orderId === o5.id ? { cancelledAt: at(-18, 12) } : {}),
      },
    });
    if (fulfilled !== null) {
      await prisma.stockMovement.updateMany({ where: { orderId }, data: { createdAt: at(fulfilled, 15) } });
    }
  }

  const invoiceDates: [number, number, number | null][] = [
    [paidInvoice.id, -120, null],
    [overdueInvoice.id, -50, null],
    [partInvoice.id, -40, null],
    [cancelledInvoice.id, -15, -14],
    [sentInvoice.id, -5, null],
    [draftInvoice.id, -1, null],
  ];
  for (const [invoiceId, issued, cancelled] of invoiceDates) {
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: {
        createdAt: at(issued, 9),
        ...(invoiceId !== draftInvoice.id ? { sentAt: at(issued, 10) } : {}),
        ...(cancelled !== null ? { cancelledAt: at(cancelled, 14) } : {}),
      },
    });
    await prisma.invoiceStatusHistory.updateMany({ where: { invoiceId, toStatus: "draft" }, data: { createdAt: at(issued, 9) } });
    await prisma.invoiceStatusHistory.updateMany({ where: { invoiceId, toStatus: "sent" }, data: { createdAt: at(issued, 10) } });
    if (cancelled !== null) {
      await prisma.invoiceStatusHistory.updateMany({ where: { invoiceId, toStatus: "cancelled" }, data: { createdAt: at(cancelled, 14) } });
    }
  }
  const paid = await prisma.invoice.findUniqueOrThrow({ where: { id: paidInvoice.id }, select: { paidAt: true } });
  await prisma.invoiceStatusHistory.updateMany({ where: { invoiceId: paidInvoice.id, toStatus: "paid" }, data: { createdAt: paid.paidAt! } });
  for (const payment of await prisma.payment.findMany({ select: { id: true, paidAt: true } })) {
    await prisma.payment.update({ where: { id: payment.id }, data: { createdAt: payment.paidAt } });
  }

  await appPrisma.$disconnect();
  console.log("  5 orders (2 fulfilled, 1 confirmed, 1 draft, 1 cancelled), 6 invoices, 4 payments");
}
