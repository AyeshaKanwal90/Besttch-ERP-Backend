import { Prisma, ShipmentStatus } from "@prisma/client";
import { prisma } from "../config/prisma";
import { can, CrmActor, pageMeta } from "./crmAccess";
import { userRefSelect } from "./crmFormat";
import { formatClientShipment, formatShipment, shipmentSelect, viewMode, viewScope } from "./shipmentFormat";

/**
 * Shipment reports. shipment_reports.view covers every shipment;
 * shipment_reports.view.team only those assigned to the caller. `from` /
 * `to` filter on the shipment's createdAt (`to` is exclusive).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const UNASSIGNED = "Unassigned";

const ratio = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 10000) / 10000);
const round1 = (value: number) => Math.round(value * 10) / 10;

function averageDays(spans: number[]) {
  return spans.length ? round1(spans.reduce((sum, ms) => sum + ms, 0) / spans.length / DAY_MS) : 0;
}

function reportScope(actor: CrmActor) {
  const all = can(actor, "shipment_reports.view");
  return { all, where: (all ? {} : { assignedToId: actor.id }) as Prisma.ShipmentWhereInput };
}

const STATUS_EVENTS = ["status_change", "delay_flagged", "delay_cleared"] as const;

/**
 * Delivered by the end of the expected day. expectedDeliveryAt is a
 * date-only value (UTC midnight standing for a server-local calendar day).
 */
export function deliveredOnTime(row: { deliveredAt: Date | null; expectedDeliveryAt: Date | null }) {
  if (!row.deliveredAt || !row.expectedDeliveryAt) return false;
  const e = row.expectedDeliveryAt;
  const endOfDay = new Date(e.getUTCFullYear(), e.getUTCMonth(), e.getUTCDate() + 1);
  return row.deliveredAt < endOfDay;
}

/** Monday of the date's week, local time. */
function weekStart(date: Date) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  return day;
}

const localKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

type Row = {
  status: ShipmentStatus;
  carrier: string | null;
  isDelayed: boolean;
  expectedDeliveryAt: Date | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  createdAt: Date;
  events: { at: Date }[];
};

function stats(rows: Row[]) {
  const delivered = rows.filter((row) => row.status === "delivered");
  const withDate = delivered.filter((row) => row.expectedDeliveryAt && row.deliveredAt);
  const onTime = withDate.filter(deliveredOnTime).length;
  const transit = delivered.filter((row) => row.shippedAt && row.deliveredAt).map((row) => row.deliveredAt!.getTime() - row.shippedAt!.getTime());
  return { delivered: delivered.length, onTime, onTimeRate: ratio(onTime, withDate.length), avgTransitDays: averageDays(transit) };
}

export async function getSummary(actor: CrmActor, params: { from?: Date; to?: Date; carrier?: string }) {
  const { all, where: scope } = reportScope(actor);
  const carrierWhere: Prisma.ShipmentWhereInput = !params.carrier
    ? {}
    : params.carrier.toLowerCase() === UNASSIGNED.toLowerCase()
      ? { carrier: null }
      : { carrier: { equals: params.carrier, mode: "insensitive" } };

  const rows: Row[] = await prisma.shipment.findMany({
    where: {
      AND: [scope, carrierWhere, params.from || params.to ? { createdAt: { gte: params.from, lt: params.to } } : {}],
    },
    select: {
      status: true,
      carrier: true,
      isDelayed: true,
      expectedDeliveryAt: true,
      shippedAt: true,
      deliveredAt: true,
      createdAt: true,
      events: { where: { type: "delay_flagged" }, select: { at: true } },
    },
  });

  const count = (status: ShipmentStatus) => rows.filter((row) => row.status === status).length;
  const overall = stats(rows);
  const fulfilment = rows.filter((row) => row.shippedAt).map((row) => row.shippedAt!.getTime() - row.createdAt.getTime());

  const totals = {
    created: rows.length,
    pending: count("pending"),
    packed: count("packed"),
    shipped: count("shipped"),
    delivered: count("delivered"),
    inTransit: count("shipped"),
    delayed: rows.filter((row) => row.isDelayed && row.status !== "delivered").length,
    everDelayed: rows.filter((row) => row.isDelayed || row.events.length > 0).length,
    onTimeRate: overall.onTimeRate,
    avgTransitDays: overall.avgTransitDays,
    avgFulfilmentDays: averageDays(fulfilment),
  };

  const carriers = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.carrier ?? UNASSIGNED;
    carriers.set(key, [...(carriers.get(key) ?? []), row]);
  }
  const byCarrier = [...carriers.entries()]
    .map(([carrier, group]) => {
      const s = stats(group);
      return {
        carrier,
        shipments: group.length,
        delivered: s.delivered,
        onTime: s.onTime,
        onTimeRate: s.onTimeRate,
        avgTransitDays: s.avgTransitDays,
        delayed: group.filter((row) => row.isDelayed).length,
      };
    })
    .sort((a, b) => b.shipments - a.shipments || a.carrier.localeCompare(b.carrier));

  return { totals, byCarrier, byPeriod: byWeek(rows, params), scope: all ? ("all" as const) : ("mine" as const) };
}

/** Weekly buckets (Monday start) over the window, or the last 12 weeks. */
function byWeek(rows: Row[], params: { from?: Date; to?: Date }) {
  const end = weekStart(params.to ? new Date(params.to.getTime() - 1) : new Date());
  let start = weekStart(params.from ?? new Date(end.getTime() - 11 * 7 * DAY_MS));
  // At most five years of weeks.
  const earliest = new Date(end.getFullYear() - 5, end.getMonth(), end.getDate());
  if (start < earliest) start = weekStart(earliest);

  const buckets = new Map<string, { period: string; created: number; shipped: number; delivered: number; delayed: number }>();
  for (const week = new Date(start); week <= end; week.setDate(week.getDate() + 7)) {
    const period = localKey(week);
    buckets.set(period, { period, created: 0, shipped: 0, delivered: 0, delayed: 0 });
  }
  const add = (date: Date | null, field: "created" | "shipped" | "delivered" | "delayed") => {
    const bucket = date ? buckets.get(localKey(weekStart(date))) : undefined;
    if (bucket) bucket[field] += 1;
  };
  for (const row of rows) {
    add(row.createdAt, "created");
    add(row.shippedAt, "shipped");
    add(row.deliveredAt, "delivered");
    row.events.forEach((event) => add(event.at, "delayed"));
  }
  return [...buckets.values()];
}

/** Status and delay events, newest first. */
export async function getHistory(
  actor: CrmActor,
  params: { from?: Date; to?: Date; status?: ShipmentStatus; page: number; perPage: number }
) {
  const { where: scope } = reportScope(actor);
  const where: Prisma.ShipmentEventWhereInput = {
    type: { in: [...STATUS_EVENTS] },
    shipment: scope,
    ...(params.status ? { toStatus: params.status } : {}),
    ...(params.from || params.to ? { at: { gte: params.from, lt: params.to } } : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.shipmentEvent.count({ where }),
    prisma.shipmentEvent.findMany({
      where,
      select: {
        id: true,
        at: true,
        type: true,
        fromStatus: true,
        toStatus: true,
        note: true,
        shipment: { select: { id: true, shipmentNumber: true } },
        user: { select: userRefSelect },
      },
      orderBy: [{ at: "desc" }, { id: "desc" }],
      skip: (params.page - 1) * params.perPage,
      take: params.perPage,
    }),
  ]);
  return { events: rows, meta: pageMeta(params.page, params.perPage, total) };
}

/** The dashboard's logistics block, scoped like the lists; null without any shipments view permission. */
export async function getDashboardStats(actor: CrmActor) {
  const mode = viewMode(actor);
  if (!mode) return null;
  const scope = await viewScope(actor, mode);
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const countWhere = (where: Prisma.ShipmentWhereInput) => prisma.shipment.count({ where: { AND: [scope, where] } });

  const [inTransit, deliveredThisMonth, delayed, pending, packed, recent] = await Promise.all([
    countWhere({ status: "shipped" }),
    countWhere({ status: "delivered", deliveredAt: { gte: monthStart } }),
    countWhere({ isDelayed: true, status: { not: "delivered" } }),
    countWhere({ status: "pending" }),
    countWhere({ status: "packed" }),
    prisma.shipment.findMany({ where: scope, select: shipmentSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 5 }),
  ]);

  return {
    inTransit,
    deliveredThisMonth,
    delayed,
    pending,
    packed,
    recentShipments: mode === "own" ? recent.map(formatClientShipment) : recent.map((row) => formatShipment(row)),
  };
}
