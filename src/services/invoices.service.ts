import { InvoiceStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { addDays, todayDate } from "../utils/dates";
import { lineTotal, roundMoney, sumMoney, taxAmount } from "../utils/money";
import { audit } from "./audit.service";
import { pageMeta } from "./crmAccess";
import { formatInvoice, formatInvoiceDetail, invoiceDetailSelect, invoiceSelect, statusFilter } from "./erpFormat";
import { nextNumber } from "./numbering.service";
import { assertCompanyAndContact } from "./orders.service";
import { getBusinessSettings } from "./settings.service";

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

/**
 * Invoices are drafts until issued. Issuing assigns the INV-YYYY number
 * (YYYY = issue date year) in the same transaction, and only drafts can
 * be deleted, so issued numbers are gap-free. Status changes claim the
 * row with a conditional update and write an InvoiceStatusHistory row.
 */

export interface InvoiceLineInput {
  productId?: number | null;
  description?: string | null;
  quantity: number;
  unitPrice?: number;
}

export interface CreateInvoiceInput {
  companyId: number;
  contactId?: number | null;
  orderId?: number | null;
  issueDate?: Date;
  dueDate?: Date;
  taxRate?: number;
  notes?: string | null;
  lines: InvoiceLineInput[];
}

export type UpdateInvoiceInput = Partial<CreateInvoiceInput>;

export interface InvoiceFilters {
  search?: string;
  status?: InvoiceStatus;
  companyId?: number;
  orderId?: number;
  /** Issue date range, both ends inclusive. */
  from?: Date;
  to?: Date;
}

export interface ListInvoicesParams extends InvoiceFilters {
  sort: "issueDate" | "dueDate" | "total" | "number" | "createdAt";
  direction?: "asc" | "desc";
  page: number;
  perPage: number;
}

function invalid(field: string, message: string): never {
  throw ApiError.unprocessable("Validation failed", { [field]: [message] });
}

export async function writeHistory(
  tx: Tx,
  invoiceId: number,
  change: { from: InvoiceStatus | null; to: InvoiceStatus; userId: number | null; note?: string | null }
) {
  await tx.invoiceStatusHistory.create({
    data: { invoiceId, fromStatus: change.from, toStatus: change.to, userId: change.userId, note: change.note ?? null },
  });
}

export function invoiceWhere(filters: InvoiceFilters, today = todayDate()): Prisma.InvoiceWhereInput {
  return {
    AND: [
      filters.search
        ? {
            OR: [
              { number: { contains: filters.search, mode: "insensitive" } },
              { company: { name: { contains: filters.search, mode: "insensitive" } } },
            ],
          }
        : {},
      filters.status ? statusFilter(filters.status, today) : {},
      filters.companyId ? { companyId: filters.companyId } : {},
      filters.orderId ? { orderId: filters.orderId } : {},
      filters.from || filters.to ? { issueDate: { gte: filters.from, lte: filters.to } } : {},
    ],
  };
}

export async function getInvoice(id: number, db: Db = prisma) {
  const invoice = await db.invoice.findUnique({ where: { id }, select: invoiceDetailSelect });
  if (!invoice) throw ApiError.notFound("Invoice not found");
  return formatInvoiceDetail(invoice);
}

export async function listInvoices(params: ListInvoicesParams) {
  const where = invoiceWhere(params);
  const direction = params.direction ?? "desc";
  const orderBy: Prisma.InvoiceOrderByWithRelationInput[] =
    params.sort === "number"
      ? [{ number: { sort: direction, nulls: "last" } }, { id: direction }]
      : [{ [params.sort]: direction }, { id: direction }];

  const [total, rows] = await Promise.all([
    prisma.invoice.count({ where }),
    prisma.invoice.findMany({
      where,
      select: invoiceSelect,
      orderBy,
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);
  const today = todayDate();
  return { invoices: rows.map((row) => formatInvoice(row, today)), meta: pageMeta(params.page, params.perPage, total) };
}

/** Checks products and fills in default descriptions, prices and line totals. */
async function resolveLines(lines: InvoiceLineInput[]) {
  const ids = [...new Set(lines.map((line) => line.productId).filter((id): id is number => !!id))];
  const products = ids.length
    ? await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, unitPrice: true } })
    : [];

  const errors: Record<string, string[]> = {};
  const resolved = lines.map((line, index) => {
    const product = line.productId ? products.find((p) => p.id === line.productId) : undefined;
    if (line.productId && !product) errors[`lines.${index}.productId`] = ["Product does not exist"];

    const description = line.description || product?.name;
    if (!description && !line.productId) errors[`lines.${index}.description`] = ["Enter a description or choose a product"];
    if (line.unitPrice === undefined && !line.productId) errors[`lines.${index}.unitPrice`] = ["Enter a unit price"];

    const unitPrice = roundMoney(line.unitPrice ?? product?.unitPrice ?? 0);
    const quantity = roundMoney(line.quantity);
    return {
      productId: line.productId ?? null,
      description: description ?? "",
      quantity,
      unitPrice,
      lineTotal: lineTotal(quantity, unitPrice),
    };
  });
  if (Object.keys(errors).length) throw ApiError.unprocessable("Validation failed", errors);

  return { lines: resolved, subtotal: sumMoney(resolved.map((line) => line.lineTotal)) };
}

function totals(subtotal: Prisma.Decimal, taxRate: Prisma.Decimal.Value) {
  const tax = taxAmount(subtotal, taxRate);
  return { subtotal, taxRate: roundMoney(taxRate), tax, total: roundMoney(subtotal.plus(tax)) };
}

/**
 * Locks an order for invoicing (confirmed or fulfilled only) and refuses
 * a second live invoice for it. Runs inside the creating transaction, so
 * two concurrent requests can't both invoice the same order.
 */
async function claimOrderForInvoice(tx: Tx, orderId: number, excludeInvoiceId?: number) {
  const locked = await tx.order.updateMany({
    where: { id: orderId, status: { in: ["confirmed", "fulfilled"] } },
    data: { updatedAt: new Date() },
  });
  if (locked.count !== 1) {
    const order = await tx.order.findUnique({ where: { id: orderId }, select: { status: true } });
    if (!order) throw ApiError.notFound("Order not found");
    throw ApiError.unprocessable(`Only confirmed or fulfilled orders can be invoiced (this one is ${order.status})`);
  }

  const existing = await tx.invoice.findFirst({
    where: { orderId, status: { not: "cancelled" }, ...(excludeInvoiceId ? { id: { not: excludeInvoiceId } } : {}) },
    select: { id: true, number: true },
  });
  if (existing) {
    throw ApiError.conflict(`This order already has an invoice (${existing.number ?? `Draft #${existing.id}`})`);
  }
}

async function assertOrderCompany(orderId: number, companyId: number) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { companyId: true } });
  if (!order) invalid("orderId", "Order does not exist");
  if (order.companyId !== companyId) invalid("orderId", "Order belongs to another company");
}

function assertDates(issueDate: Date, dueDate: Date) {
  if (dueDate < issueDate) invalid("dueDate", "Due date can't be before the issue date");
}

/** New invoices are drafts; tax rate and payment terms default to the settings. */
export async function createInvoice(input: CreateInvoiceInput, userId: number) {
  await assertCompanyAndContact(input.companyId, input.contactId);
  if (input.orderId) await assertOrderCompany(input.orderId, input.companyId);

  const settings = await getBusinessSettings();
  const issueDate = input.issueDate ?? todayDate();
  const dueDate = input.dueDate ?? addDays(issueDate, settings.paymentTermsDays);
  assertDates(issueDate, dueDate);
  const { lines, subtotal } = await resolveLines(input.lines);

  return prisma.$transaction(async (tx) => {
    if (input.orderId) await claimOrderForInvoice(tx, input.orderId);
    const invoice = await tx.invoice.create({
      data: {
        companyId: input.companyId,
        contactId: input.contactId ?? null,
        orderId: input.orderId ?? null,
        currency: settings.currency,
        issueDate,
        dueDate,
        ...totals(subtotal, input.taxRate ?? settings.taxRate),
        notes: input.notes ?? null,
        createdById: userId,
        lines: { create: lines },
        history: { create: { fromStatus: null, toStatus: "draft", userId } },
      },
      select: { id: true },
    });
    return getInvoice(invoice.id, tx);
  });
}

/** Drafts only. `lines` replaces every line; totals are recalculated. */
export async function updateInvoice(id: number, input: UpdateInvoiceInput) {
  const existing = await prisma.invoice.findUnique({
    where: { id },
    select: { status: true, companyId: true, contactId: true, orderId: true, issueDate: true, dueDate: true, taxRate: true, subtotal: true },
  });
  if (!existing) throw ApiError.notFound("Invoice not found");
  if (existing.status !== "draft") throw ApiError.unprocessable("Only draft invoices can be edited");

  const companyId = input.companyId ?? existing.companyId;
  const contactId = input.contactId !== undefined ? input.contactId : existing.contactId;
  const orderId = input.orderId !== undefined ? input.orderId : existing.orderId;
  if (input.companyId !== undefined || input.contactId !== undefined) await assertCompanyAndContact(companyId, contactId);
  if (orderId && (input.orderId !== undefined || input.companyId !== undefined)) await assertOrderCompany(orderId, companyId);

  const issueDate = input.issueDate ?? existing.issueDate;
  const dueDate = input.dueDate ?? existing.dueDate;
  assertDates(issueDate, dueDate);

  const resolved = input.lines ? await resolveLines(input.lines) : null;
  const money = totals(resolved?.subtotal ?? existing.subtotal, input.taxRate ?? existing.taxRate);

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.invoice.updateMany({
      where: { id, status: "draft" },
      data: {
        companyId,
        contactId,
        orderId,
        issueDate,
        dueDate,
        ...money,
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
    });
    if (claimed.count !== 1) throw ApiError.unprocessable("Only draft invoices can be edited");
    if (orderId && input.orderId !== undefined && input.orderId !== existing.orderId) {
      await claimOrderForInvoice(tx, orderId, id);
    }

    if (resolved) {
      await tx.invoiceLine.deleteMany({ where: { invoiceId: id } });
      if (resolved.lines.length) {
        await tx.invoiceLine.createMany({ data: resolved.lines.map((line) => ({ ...line, invoiceId: id })) });
      }
    }
    return getInvoice(id, tx);
  });
}

/**
 * Draft -> sent inside `tx`: claims the draft, checks it has something to
 * bill, then takes the next number for the issue date's year with the
 * current invoice prefix. Any error rolls the whole transaction back,
 * number and audit entry included.
 */
export async function issueInTx(
  tx: Tx,
  id: number,
  userId: number,
  note?: string | null,
  action: "invoice.issued" | "invoice.sent" = "invoice.issued"
) {
  const claimed = await tx.invoice.updateMany({
    where: { id, status: "draft" },
    data: { status: "sent", sentAt: new Date() },
  });
  if (claimed.count !== 1) {
    const invoice = await tx.invoice.findUnique({ where: { id }, select: { status: true } });
    if (!invoice) throw ApiError.notFound("Invoice not found");
    throw ApiError.unprocessable("This invoice has already been issued");
  }

  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id },
    select: { issueDate: true, total: true, _count: { select: { lines: true } } },
  });
  if (invoice._count.lines === 0 || new Prisma.Decimal(invoice.total).lte(0)) {
    throw ApiError.unprocessable("Add at least one line with an amount before issuing the invoice");
  }

  const { invoicePrefix } = await getBusinessSettings(tx);
  const number = await nextNumber(tx, invoicePrefix, invoice.issueDate.getUTCFullYear());
  await tx.invoice.update({ where: { id }, data: { number } });
  await writeHistory(tx, id, { from: "draft", to: "sent", userId, note: note ?? null });
  await audit(tx, userId, {
    action,
    entityType: "invoice",
    entityId: id,
    summary: `${action === "invoice.sent" ? "Issued and sent" : "Issued"} invoice ${number}`,
    meta: { number, from: "draft", to: "sent" },
  });
  return number;
}

/** Issues a draft without emailing it. */
export async function issueInvoice(id: number, userId: number) {
  return prisma.$transaction(async (tx) => {
    await issueInTx(tx, id, userId, "Issued");
    return getInvoice(id, tx);
  });
}

/** Drafts only, so issued numbers are never lost. */
export async function deleteInvoice(id: number) {
  const deleted = await prisma.invoice.deleteMany({ where: { id, status: "draft" } });
  if (deleted.count === 1) {
    await audit(prisma, undefined, {
      action: "invoice.deleted",
      entityType: "invoice",
      entityId: id,
      summary: `Deleted draft invoice #${id}`,
      meta: { number: null, from: "draft", to: null },
    });
    return;
  }

  const invoice = await prisma.invoice.findUnique({ where: { id }, select: { number: true } });
  if (!invoice) throw ApiError.notFound("Invoice not found");
  throw ApiError.unprocessable(
    invoice.number ? "Issued invoices can't be deleted; cancel them instead" : "Only draft invoices can be deleted"
  );
}

/**
 * A draft invoice for a confirmed or fulfilled order: company, billing
 * contact and lines are copied (description "<product name> (<sku>)"),
 * with the current tax rate and payment terms. 409 if the order already
 * has an invoice that isn't cancelled.
 */
export async function createInvoiceFromOrder(orderId: number, userId: number) {
  const settings = await getBusinessSettings();
  const issueDate = todayDate();

  return prisma.$transaction(async (tx) => {
    await claimOrderForInvoice(tx, orderId);
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        companyId: true,
        contactId: true,
        lines: {
          select: { productId: true, quantity: true, unitPrice: true, lineTotal: true, product: { select: { name: true, sku: true } } },
          orderBy: { id: "asc" },
        },
      },
    });

    const lines = order.lines.map((line) => ({
      productId: line.productId,
      description: `${line.product.name} (${line.product.sku})`,
      quantity: roundMoney(line.quantity),
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
    }));

    const invoice = await tx.invoice.create({
      data: {
        companyId: order.companyId,
        contactId: order.contactId,
        orderId,
        currency: settings.currency,
        issueDate,
        dueDate: addDays(issueDate, settings.paymentTermsDays),
        ...totals(sumMoney(lines.map((line) => line.lineTotal)), settings.taxRate),
        createdById: userId,
        lines: { create: lines },
        history: { create: { fromStatus: null, toStatus: "draft", userId } },
      },
      select: { id: true },
    });
    return getInvoice(invoice.id, tx);
  });
}
