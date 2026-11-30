import { OrderStatus, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { ApiError } from "../utils/ApiError";
import { lineTotal, roundMoney, sumMoney } from "../utils/money";
import { pageMeta } from "./crmAccess";
import { formatOrder, formatOrderDetail, orderDetailSelect, orderSelect } from "./erpFormat";
import { nextNumber } from "./numbering.service";
import { MovementInput, recordMovements } from "./stockMovements.service";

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

/** The order's shipment that hasn't shipped yet, if any. */
async function openShipment(db: Db, orderId: number) {
  return db.shipment.findFirst({
    where: { orderId, status: { in: ["pending", "packed"] } },
    select: { shipmentNumber: true },
  });
}

/**
 * Draft or confirmed -> cancelled. Fulfilled orders can't be cancelled,
 * nor orders with a pending or packed shipment (it holds their items).
 */
export async function cancelOrder(id: number, reason?: string | null) {
  return prisma.$transaction(async (tx) => {
    // Serialises with shipment creation.
    await lockStock(tx);
    if (await openShipment(tx, id)) throw ApiError.unprocessable("Delete the shipment first");

    const claimed = await tx.order.updateMany({
      where: { id, status: { in: ["draft", "confirmed"] } },
      data: { status: "cancelled", cancelledAt: new Date(), cancelReason: reason ?? null },
    });
    if (claimed.count !== 1) await refuse(tx, id, "cancel");
    return getOrder(id, tx);
  });
}

// Serialises the stock checks of confirm and fulfil, so two orders can't
// both reserve or take the last units. Held until the transaction ends.
const STOCK_LOCK_KEY = 72_410_001;

export async function lockStock(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${STOCK_LOCK_KEY}::bigint)`;
}

function notEnoughStock(errors: Record<string, string[]>): never {
  throw ApiError.unprocessable("Not enough stock", errors);
}

/**
 * Draft -> confirmed. Every product's requested quantity (summed over its
 * lines) must fit in what's available: in-stock units minus the
 * quantities on other confirmed orders.
 */
export async function confirmOrder(id: number) {
  return prisma.$transaction(async (tx) => {
    await lockStock(tx);
    const claimed = await tx.order.updateMany({
      where: { id, status: "draft" },
      data: { status: "confirmed", confirmedAt: new Date() },
    });
    if (claimed.count !== 1) await refuse(tx, id, "confirm");

    const lines = await tx.orderLine.findMany({
      where: { orderId: id },
      select: { productId: true, quantity: true },
      orderBy: { id: "asc" },
    });
    if (!lines.length) throw ApiError.unprocessable("Add at least one line before confirming the order");

    const requested = new Map<number, number>();
    for (const line of lines) requested.set(line.productId, (requested.get(line.productId) ?? 0) + line.quantity);

    const stock = await stockFor(tx, [...requested.keys()], id);
    const errors: Record<string, string[]> = {};
    lines.forEach((line, index) => {
      const available = stock.get(line.productId)?.available ?? 0;
      if (requested.get(line.productId)! > available) errors[`lines.${index}`] = [`Only ${available} available`];
    });
    if (Object.keys(errors).length) notEnoughStock(errors);

    return getOrder(id, tx);
  });
}

// Items held by a shipment that hasn't shipped yet stay in stock but are
// spoken for, so neither fulfilment nor another shipment may take them.
const NOT_ON_A_SHIPMENT = { shipmentItems: { none: { shipment: { status: { in: ["pending", "packed"] } } } } } satisfies Prisma.ItemWhereInput;

/**
 * In-stock items of a product that no unshipped shipment holds: the
 * preferred warehouse first, then the oldest.
 */
export async function pickItems(tx: Tx, productId: number, quantity: number, warehouseId: number | null, taken: Set<number>) {
  const select = { id: true, warehouseId: true } as const;
  const orderBy = [{ createdAt: "asc" as const }, { id: "asc" as const }];

  const preferred = warehouseId
    ? await tx.item.findMany({
        where: { productId, status: "in_stock", warehouseId, id: { notIn: [...taken] }, ...NOT_ON_A_SHIPMENT },
        select,
        orderBy,
        take: quantity,
      })
    : [];
  if (preferred.length >= quantity) return preferred;

  const others = await tx.item.findMany({
    where: {
      productId,
      status: "in_stock",
      id: { notIn: [...taken, ...preferred.map((item) => item.id)] },
      ...(warehouseId ? { warehouseId: { not: warehouseId } } : {}),
      ...NOT_ON_A_SHIPMENT,
    },
    select,
    orderBy,
    take: quantity - preferred.length,
  });
  return [...preferred, ...others];
}

/**
 * Confirmed -> fulfilled, in one transaction: picks in-stock items for
 * every line, marks them sold at the line's unit price, writes an
 * out/sale stock movement per item and stores the item ids on the line.
 * If stock ran out since the order was confirmed nothing changes. Orders
 * with a pending or packed shipment are fulfilled by shipping it instead.
 */
export async function fulfilOrder(id: number, options: { warehouseId?: number | null; userId: number }) {
  const warehouseId = options.warehouseId ?? null;
  if (warehouseId) {
    const warehouse = await prisma.warehouse.findUnique({ where: { id: warehouseId }, select: { id: true } });
    if (!warehouse) invalid("warehouseId", "Warehouse does not exist");
  }

  return prisma.$transaction(
    async (tx) => {
      await lockStock(tx);
      const shipment = await openShipment(tx, id);
      if (shipment) {
        throw ApiError.unprocessable(`This order ships with ${shipment.shipmentNumber}; mark the shipment shipped instead`);
      }
      const claimed = await tx.order.updateMany({
        where: { id, status: "confirmed" },
        data: { status: "fulfilled", fulfilledAt: new Date() },
      });
      if (claimed.count !== 1) await refuse(tx, id, "fulfil");

      const order = await tx.order.findUniqueOrThrow({
        where: { id },
        select: {
          orderNumber: true,
          lines: { select: { id: true, productId: true, quantity: true, unitPrice: true }, orderBy: { id: "asc" } },
        },
      });

      const taken = new Set<number>();
      const errors: Record<string, string[]> = {};
      const picks: { line: (typeof order.lines)[number]; items: { id: number; warehouseId: number }[] }[] = [];
      for (const [index, line] of order.lines.entries()) {
        const items = await pickItems(tx, line.productId, line.quantity, warehouseId, taken);
        if (items.length < line.quantity) errors[`lines.${index}`] = [`Only ${items.length} in stock`];
        items.forEach((item) => taken.add(item.id));
        picks.push({ line, items });
      }
      if (Object.keys(errors).length) notEnoughStock(errors);

      const movements: MovementInput[] = [];
      for (const { line, items } of picks) {
        const ids = items.map((item) => item.id);
        const sold = await tx.item.updateMany({
          where: { id: { in: ids }, status: "in_stock" },
          data: { status: "sold", price: line.unitPrice },
        });
        if (sold.count !== ids.length) {
          throw ApiError.conflict("Stock changed while the order was being fulfilled. Try again.");
        }
        await tx.orderLine.update({ where: { id: line.id }, data: { itemIds: ids } });

        for (const item of items) {
          movements.push({
            productId: line.productId,
            warehouseId: item.warehouseId,
            itemId: item.id,
            type: "out",
            reason: "sale",
            quantity: 1,
            userId: options.userId,
            reference: order.orderNumber,
            orderId: id,
          });
        }
      }
      await recordMovements(tx, movements);

      return getOrder(id, tx);
    },
    { timeout: 30000 }
  );
}
