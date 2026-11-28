import { OrderStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { lineTotal, roundMoney, sumMoney } from "../utils/money";
import { pageMeta } from "./crmAccess";
import { formatOrder, formatOrderDetail, orderDetailSelect, orderSelect } from "./erpFormat";
import { nextNumber } from "./numbering.service";

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;

/**
 * Orders: draft -> confirmed -> fulfilled, or cancelled before fulfilment.
 * Orders are never deleted, so ORD numbers stay gap-free. Every status
 * change claims the order with a conditional update (`where status = X`),
 * so two concurrent requests can't both move it.
 */

export interface OrderLineInput {
  productId: number;
  quantity: number;
  unitPrice?: number;
}

export interface CreateOrderInput {
  companyId: number;
  contactId?: number | null;
  notes?: string | null;
  lines: OrderLineInput[];
}

export type UpdateOrderInput = Partial<CreateOrderInput>;

export interface ListOrdersParams {
  search?: string;
  status?: OrderStatus;
  companyId?: number;
  from?: Date;
  /** Exclusive upper bound. */
  to?: Date;
  sort: "createdAt" | "orderNumber" | "subtotal";
  direction?: "asc" | "desc";
  page: number;
  perPage: number;
}

function invalid(field: string, message: string): never {
  throw ApiError.unprocessable("Validation failed", { [field]: [message] });
}

/**
 * In-stock units per product, and what's left after the quantities on
 * other confirmed (not yet fulfilled) orders.
 */
export async function stockFor(db: Db, productIds: number[], excludeOrderId?: number) {
  const ids = [...new Set(productIds)];
  const stock = new Map<number, { inStock: number; available: number }>();
  if (!ids.length) return stock;

  const inStock = await db.item.groupBy({
    by: ["productId"],
    where: { productId: { in: ids }, status: "in_stock" },
    _count: { _all: true },
  });
  const reserved = await db.orderLine.groupBy({
    by: ["productId"],
    where: {
      productId: { in: ids },
      order: { status: "confirmed", ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}) },
    },
    _sum: { quantity: true },
  });

  for (const id of ids) {
    const units = inStock.find((row) => row.productId === id)?._count._all ?? 0;
    const held = reserved.find((row) => row.productId === id)?._sum.quantity ?? 0;
    stock.set(id, { inStock: units, available: Math.max(0, units - held) });
  }
  return stock;
}

/** Company must be live; the contact, if any, must belong to it. */
export async function assertCompanyAndContact(companyId: number, contactId: number | null | undefined) {
  const company = await prisma.company.findFirst({ where: { id: companyId, deletedAt: null }, select: { id: true } });
  if (!company) invalid("companyId", "Company does not exist");

  if (contactId) {
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, deletedAt: null },
      select: { companyId: true },
    });
    if (!contact) invalid("contactId", "Contact does not exist");
    if (contact.companyId !== companyId) invalid("contactId", "Contact does not belong to this company");
  }
}

/** Checks the products and fills in default prices and line totals. */
async function resolveLines(lines: OrderLineInput[]) {
  const ids = [...new Set(lines.map((line) => line.productId))];
  const products = ids.length
    ? await prisma.product.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true, unitPrice: true, isActive: true },
      })
    : [];

  const errors: Record<string, string[]> = {};
  const resolved = lines.map((line, index) => {
    const product = products.find((p) => p.id === line.productId);
    if (!product) errors[`lines.${index}.productId`] = ["Product does not exist"];
    else if (!product.isActive) errors[`lines.${index}.productId`] = ["Product is inactive"];

    const unitPrice = roundMoney(line.unitPrice ?? product?.unitPrice ?? 0);
    return {
      productId: line.productId,
      quantity: line.quantity,
      unitPrice,
      lineTotal: lineTotal(line.quantity, unitPrice),
    };
  });
  if (Object.keys(errors).length) throw ApiError.unprocessable("Validation failed", errors);

  return { lines: resolved, subtotal: sumMoney(resolved.map((line) => line.lineTotal)) };
}

/** Throws the right error after a status claim matched nothing. */
async function refuse(db: Db, id: number, action: "edit" | "confirm" | "fulfil" | "cancel"): Promise<never> {
  const order = await db.order.findUnique({ where: { id }, select: { status: true } });
  if (!order) throw ApiError.notFound("Order not found");

  if (action === "cancel") {
    throw ApiError.unprocessable(
      order.status === "fulfilled" ? "Fulfilled orders can't be cancelled" : "This order is already cancelled"
    );
  }
  const messages = {
    edit: "Only draft orders can be edited",
    confirm: "Only draft orders can be confirmed",
    fulfil: "Only confirmed orders can be fulfilled",
  };
  throw ApiError.unprocessable(`${messages[action]} (this one is ${order.status})`);
}

export async function getOrder(id: number, db: Db = prisma) {
  const order = await db.order.findUnique({ where: { id }, select: orderDetailSelect });
  if (!order) throw ApiError.notFound("Order not found");

  const stock = await stockFor(db, order.lines.map((line) => line.productId), id);
  return formatOrderDetail(order, stock);
}

export async function listOrders(params: ListOrdersParams) {
  const where: Prisma.OrderWhereInput = {
    AND: [
      params.search
        ? {
            OR: [
              { orderNumber: { contains: params.search, mode: "insensitive" } },
              { company: { name: { contains: params.search, mode: "insensitive" } } },
            ],
          }
        : {},
      params.status ? { status: params.status } : {},
      params.companyId ? { companyId: params.companyId } : {},
      params.from || params.to ? { createdAt: { gte: params.from, lt: params.to } } : {},
    ],
  };
  const direction = params.direction ?? "desc";

  const [total, rows] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      select: orderSelect,
      orderBy: [{ [params.sort]: direction }, { id: direction }],
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);

  return { orders: rows.map(formatOrder), meta: pageMeta(params.page, params.perPage, total) };
}

/** New orders are drafts and take the next ORD-YYYY number. Lines may be empty. */
export async function createOrder(input: CreateOrderInput, userId: number) {
  await assertCompanyAndContact(input.companyId, input.contactId);
  const { lines, subtotal } = await resolveLines(input.lines);

  return prisma.$transaction(async (tx) => {
    const orderNumber = await nextNumber(tx, "ORD", new Date().getFullYear());
    const order = await tx.order.create({
      data: {
        orderNumber,
        companyId: input.companyId,
        contactId: input.contactId ?? null,
        notes: input.notes ?? null,
        subtotal,
        createdById: userId,
        lines: { create: lines },
      },
      select: { id: true },
    });
    return getOrder(order.id, tx);
  });
}

/** Drafts only. `lines` replaces every line. */
export async function updateOrder(id: number, input: UpdateOrderInput) {
  const existing = await prisma.order.findUnique({
    where: { id },
    select: { status: true, companyId: true, contactId: true },
  });
  if (!existing) throw ApiError.notFound("Order not found");
  if (existing.status !== "draft") await refuse(prisma, id, "edit");

  const companyId = input.companyId ?? existing.companyId;
  const contactId = input.contactId !== undefined ? input.contactId : existing.contactId;
  if (input.companyId !== undefined || input.contactId !== undefined) {
    await assertCompanyAndContact(companyId, contactId);
  }
  const resolved = input.lines ? await resolveLines(input.lines) : null;

  return prisma.$transaction(async (tx) => {
    const claimed = await tx.order.updateMany({
      where: { id, status: "draft" },
      data: {
        companyId,
        contactId,
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(resolved ? { subtotal: resolved.subtotal } : {}),
      },
    });
    if (claimed.count !== 1) await refuse(tx, id, "edit");

    if (resolved) {
      await tx.orderLine.deleteMany({ where: { orderId: id } });
      if (resolved.lines.length) {
        await tx.orderLine.createMany({ data: resolved.lines.map((line) => ({ ...line, orderId: id })) });
      }
    }
    return getOrder(id, tx);
  });
}

/** Draft or confirmed -> cancelled. Fulfilled orders can't be cancelled. */
export async function cancelOrder(id: number, reason?: string | null) {
  const claimed = await prisma.order.updateMany({
    where: { id, status: { in: ["draft", "confirmed"] } },
    data: { status: "cancelled", cancelledAt: new Date(), cancelReason: reason ?? null },
  });
  if (claimed.count !== 1) await refuse(prisma, id, "cancel");
  return getOrder(id);
}
