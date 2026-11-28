import { prisma } from "../config/prisma";
import { todayDate } from "../utils/dates";

/**
 * Stores `sent -> overdue` for every sent invoice whose due date is before
 * today (server time zone), with a history row "Past due date". Reads
 * already report these as overdue; this makes it permanent. Safe to run
 * any number of times. Returns how many invoices changed.
 */
export async function markOverdueInvoices(now = new Date()): Promise<number> {
  const today = todayDate(now);
  const due = await prisma.invoice.findMany({
    where: { status: "sent", dueDate: { lt: today } },
    select: { id: true },
    orderBy: { id: "asc" },
  });

  let changed = 0;
  for (const { id } of due) {
    const moved = await prisma.$transaction(async (tx) => {
      // A payment or cancel may have got there first.
      const claimed = await tx.invoice.updateMany({
        where: { id, status: "sent", dueDate: { lt: today } },
        data: { status: "overdue" },
      });
      if (claimed.count !== 1) return false;
      await tx.invoiceStatusHistory.create({
        data: { invoiceId: id, fromStatus: "sent", toStatus: "overdue", note: "Past due date", userId: null },
      });
      return true;
    });
    if (moved) changed += 1;
  }
  return changed;
}
