import { MovementReason, Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { emptySeries, periodOfTimestamp, ReportRange } from "../utils/reportRange";
import { countOutOfStockProducts, getStockValuation } from "./inventoryReports.service";
import { getLowStockProductIds } from "./stockLevels";

/**
 * Stock report: the current valuation for the filters, plus the stock
 * movements in the range. `in` / `out` are units received and taken out;
 * transfers only count when a warehouse is chosen (into it = in, out of
 * it = out), since across all warehouses they cancel out. byReason lists
 * every reason, transfers included.
 */

export interface StockReportFilters {
  warehouseId?: number;
  categoryId?: number;
}

export async function getStockReport(range: ReportRange, filters: StockReportFilters = {}) {
  const warehouseId = filters.warehouseId;
  const where: Prisma.StockMovementWhereInput = {
    createdAt: { gte: range.start, lt: range.end },
    ...(warehouseId ? { OR: [{ warehouseId }, { fromWarehouseId: warehouseId }, { toWarehouseId: warehouseId }] } : {}),
    ...(filters.categoryId ? { product: { categoryId: filters.categoryId } } : {}),
  };

  const [valuation, movements, lowStockIds, outOfStockCount] = await Promise.all([
    getStockValuation(filters),
    prisma.stockMovement.findMany({
      where,
      select: { type: true, reason: true, quantity: true, createdAt: true, fromWarehouseId: true, toWarehouseId: true },
    }),
    getLowStockProductIds(undefined, filters),
    countOutOfStockProducts(filters),
  ]);

  const series = emptySeries(range, { in: 0, out: 0 });
  const reasons = new Map(Object.values(MovementReason).map((reason) => [reason, 0]));
  const totals = { in: 0, out: 0 };

  for (const movement of movements) {
    reasons.set(movement.reason, (reasons.get(movement.reason) ?? 0) + movement.quantity);

    let direction: "in" | "out" | null = null;
    if (movement.type === "in") direction = "in";
    else if (movement.type === "out") direction = "out";
    else if (movement.type === "transfer" && warehouseId) {
      if (movement.toWarehouseId === warehouseId) direction = "in";
      else if (movement.fromWarehouseId === warehouseId) direction = "out";
    }
    if (!direction) continue;

    totals[direction] += movement.quantity;
    const row = series.get(periodOfTimestamp(movement.createdAt, range.groupBy));
    if (row) row[direction] += movement.quantity;
  }

  return {
    range: { from: range.from, to: range.to, groupBy: range.groupBy },
    valuation,
    movements: {
      in: totals.in,
      out: totals.out,
      byReason: [...reasons].map(([reason, quantity]) => ({ reason, quantity })),
    },
    series: [...series.values()],
    lowStockCount: lowStockIds.length,
    outOfStockCount,
  };
}

export type StockReport = Awaited<ReturnType<typeof getStockReport>>;
