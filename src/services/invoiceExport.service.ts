import { prisma } from "../config/prisma";
import { toCsv } from "../utils/csv";
import { formatDateOnly, todayDate } from "../utils/dates";
import { formatInvoice, invoiceSelect } from "./erpFormat";
import { invoiceWhere, ListInvoicesParams } from "./invoices.service";

const MAX_ROWS = 10000;

/** Invoices matching the list filters as CSV, plus its file name (invoices-YYYY-MM-DD.csv). */
export async function exportInvoicesCsv(params: Omit<ListInvoicesParams, "page" | "perPage">) {
  const today = todayDate();
  const direction = params.direction ?? "desc";
  const rows = await prisma.invoice.findMany({
    where: invoiceWhere(params, today),
    select: invoiceSelect,
    orderBy:
      params.sort === "number"
        ? [{ number: { sort: direction, nulls: "last" } }, { id: direction }]
        : [{ [params.sort]: direction }, { id: direction }],
    take: MAX_ROWS,
  });

  const csv = toCsv(
    ["Number", "Company", "Status", "Issue date", "Due date", "Subtotal", "Tax", "Total", "Paid", "Due"],
    rows
      .map((row) => formatInvoice(row, today))
      .map((invoice) => [
        invoice.number ?? `Draft #${invoice.id}`,
        invoice.company.name,
        invoice.status,
        formatDateOnly(invoice.issueDate),
        formatDateOnly(invoice.dueDate),
        invoice.subtotal.toFixed(2),
        invoice.tax.toFixed(2),
        invoice.total.toFixed(2),
        invoice.amountPaid.toFixed(2),
        invoice.amountDue.toFixed(2),
      ])
  );

  return { csv, fileName: `invoices-${formatDateOnly(today)}.csv` };
}
