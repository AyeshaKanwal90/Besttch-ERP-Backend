import { PaymentMethod, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { formatMoney, roundMoney } from "../utils/money";
import { audit } from "./audit.service";
import { getInvoice, writeHistory } from "./invoices.service";

/**
 * Payments and cancellation. Only sent / overdue invoices take payments;
 * a payment that brings amountPaid up to the total makes the invoice
 * paid. The invoice is claimed with a conditional update on its status
 * and current amountPaid, so two concurrent payments can't overpay it.
 */

export interface PaymentInput {
  amount: number;
  method: PaymentMethod;
  paidAt?: Date;
  reference?: string | null;
  notes?: string | null;
}

const PAYABLE = ["sent", "overdue"] as const;

async function payableInvoice(id: number) {
  const invoice = await prisma.invoice.findUnique({
    where: { id },
    select: { id: true, number: true, currency: true, status: true, total: true, amountPaid: true },
  });
  if (!invoice) throw ApiError.notFound("Invoice not found");
  if (!(PAYABLE as readonly string[]).includes(invoice.status)) {
    const reason = { draft: "Issue the invoice before recording payments", paid: "This invoice is already paid", cancelled: "This invoice is cancelled" };
    throw ApiError.unprocessable(reason[invoice.status as keyof typeof reason] ?? "Payments can't be recorded on this invoice");
  }
  return { ...invoice, balance: roundMoney(new Prisma.Decimal(invoice.total).minus(invoice.amountPaid)) };
}

async function applyPayment(
  invoice: Awaited<ReturnType<typeof payableInvoice>>,
  amount: Prisma.Decimal,
  input: Omit<PaymentInput, "amount">,
  userId: number
) {
  const paidAt = input.paidAt ?? new Date();
  const amountPaid = roundMoney(new Prisma.Decimal(invoice.amountPaid).plus(amount));
  const fullyPaid = amountPaid.gte(invoice.total);

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.invoice.updateMany({
      where: { id: invoice.id, status: { in: [...PAYABLE] }, amountPaid: invoice.amountPaid },
      data: { amountPaid, ...(fullyPaid ? { status: "paid", paidAt } : {}) },
    });
    if (claimed.count !== 1) {
      throw ApiError.conflict("The invoice changed while the payment was being recorded. Refresh and try again.");
    }

    await tx.payment.create({
      data: {
        invoiceId: invoice.id,
        amount,
        method: input.method,
        paidAt,
        reference: input.reference ?? null,
        notes: input.notes ?? null,
        recordedById: userId,
      },
    });
    if (fullyPaid) {
      await writeHistory(tx, invoice.id, { from: invoice.status, to: "paid", userId, note: "Paid in full" });
    }
    await audit(tx, userId, {
      action: "invoice.payment_recorded",
      entityType: "invoice",
      entityId: invoice.id,
      summary: `Recorded a payment of ${formatMoney(amount, invoice.currency)} on invoice ${invoice.number}${fullyPaid ? " (paid in full)" : ""}`,
      meta: { number: invoice.number, amount: amount.toNumber(), method: input.method, reference: input.reference ?? null },
    });
    return getInvoice(invoice.id, tx);
  });
}

export async function recordPayment(id: number, input: PaymentInput, userId: number) {
  const invoice = await payableInvoice(id);
  const amount = roundMoney(input.amount);
  if (amount.gt(invoice.balance)) {
    throw ApiError.unprocessable("Validation failed", {
      amount: [`Amount is more than the balance due (${formatMoney(invoice.balance, invoice.currency)})`],
    });
  }
  return applyPayment(invoice, amount, input, userId);
}

/** Records a payment for the whole remaining balance. */
export async function markPaid(
  id: number,
  input: { method: PaymentMethod; paidAt?: Date; reference?: string | null },
  userId: number
) {
  const invoice = await payableInvoice(id);
  return applyPayment(invoice, invoice.balance, { ...input, notes: null }, userId);
}

/**
 * Drafts can always be cancelled; sent / overdue invoices only while
 * nothing has been paid. Paid and cancelled invoices are final.
 */
export async function cancelInvoice(id: number, reason: string | null | undefined, userId: number) {
  const invoice = await prisma.invoice.findUnique({ where: { id }, select: { number: true, status: true, amountPaid: true } });
  if (!invoice) throw ApiError.notFound("Invoice not found");
  if (invoice.status === "paid") throw ApiError.unprocessable("Paid invoices can't be cancelled");
  if (invoice.status === "cancelled") throw ApiError.unprocessable("This invoice is already cancelled");
  if (new Prisma.Decimal(invoice.amountPaid).gt(0)) {
    throw ApiError.unprocessable("Invoices with payments can't be cancelled");
  }

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.invoice.updateMany({
      where: { id, status: invoice.status, amountPaid: 0 },
      data: { status: "cancelled", cancelledAt: new Date() },
    });
    if (claimed.count !== 1) {
      throw ApiError.conflict("The invoice changed while it was being cancelled. Refresh and try again.");
    }
    await writeHistory(tx, id, { from: invoice.status, to: "cancelled", userId, note: reason ?? null });
    await audit(tx, userId, {
      action: "invoice.cancelled",
      entityType: "invoice",
      entityId: id,
      summary: `Cancelled invoice ${invoice.number ?? `Draft #${id}`}`,
      meta: { number: invoice.number, from: invoice.status, to: "cancelled", reason: reason ?? null },
    });
    return getInvoice(id, tx);
  });
}
