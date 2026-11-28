import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { formatDateOnly } from "../utils/dates";
import { formatUsd } from "../utils/money";
import { getInvoice, issueInTx, writeHistory } from "./invoices.service";
import { invoiceFileName, renderInvoicePdf } from "./invoicePdf.service";
import { sendMail } from "./mail.service";
import { getBusinessSettings } from "./settings.service";

/**
 * Emails the invoice PDF. A draft is issued first (number assigned);
 * sent and overdue invoices can be re-sent. The recipient defaults to the
 * billing contact's email, then the company's.
 */
export async function sendInvoice(id: number, input: { to?: string; message?: string | null }, userId: number) {
  const invoice = await prisma.invoice.findUnique({
    where: { id },
    select: { status: true, contact: { select: { email: true } }, company: { select: { email: true } } },
  });
  if (!invoice) throw ApiError.notFound("Invoice not found");
  if (invoice.status === "paid") throw ApiError.unprocessable("Paid invoices can't be sent");
  if (invoice.status === "cancelled") throw ApiError.unprocessable("Cancelled invoices can't be sent");

  const to = input.to || invoice.contact?.email || invoice.company.email;
  if (!to) {
    throw ApiError.unprocessable("This invoice has no email address to send to", {
      to: ["Enter an email address: neither the billing contact nor the company has one"],
    });
  }

  const resend = invoice.status !== "draft";
  if (!resend) {
    await prisma.$transaction((tx) => issueInTx(tx, id, userId, `Sent to ${to}`));
  }

  const [detail, settings] = await Promise.all([getInvoice(id), getBusinessSettings()]);
  const pdf = await renderInvoicePdf(detail, settings);
  const number = detail.number!;

  const intro = input.message?.trim() || `Please find attached invoice ${number}.`;
  await sendMail({
    to,
    subject: `Invoice ${number} from ${settings.companyName}`,
    text: [
      "Hello,",
      "",
      intro,
      "",
      `Invoice: ${number}`,
      `Total: ${formatUsd(detail.total)}`,
      `Amount due: ${formatUsd(detail.amountDue)}`,
      `Due date: ${formatDateOnly(detail.dueDate)}`,
      "",
      settings.companyName,
    ].join("\n"),
    attachments: [{ filename: invoiceFileName(detail), content: pdf, contentType: "application/pdf" }],
  });

  if (resend) {
    await prisma.$transaction((tx) =>
      writeHistory(tx, id, { from: invoice.status, to: invoice.status, userId, note: `Re-sent to ${to}` })
    );
  }
  return getInvoice(id);
}
