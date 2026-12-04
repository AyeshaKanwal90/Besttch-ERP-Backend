import { ApiError } from "../src/utils/ApiError";
import {
  defaultGroupBy,
  emptySeries,
  periodOfTimestamp,
  periodsOf,
  rangeQuerySchema,
  resolveRange,
} from "../src/utils/reportRange";

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

function errorOf(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    return error as ApiError;
  }
  throw new Error("expected an error");
}

describe("resolveRange", () => {
  it("defaults to the last 30 days ending today, by day", () => {
    const range = resolveRange({}, new Date(2026, 11, 4, 15, 30));

    expect(range).toMatchObject({ from: "2026-11-05", to: "2026-12-04", groupBy: "day" });
    expect(range.start).toEqual(new Date(2026, 10, 5));
    expect(range.end).toEqual(new Date(2026, 11, 5));
    expect(range.fromDate).toEqual(day("2026-11-05"));
    expect(range.toDate).toEqual(day("2026-12-04"));
  });

  it("picks day up to 31 days, week up to 183 and month beyond", () => {
    expect(defaultGroupBy(day("2026-01-01"), day("2026-01-31"))).toBe("day");
    expect(defaultGroupBy(day("2026-01-01"), day("2026-02-01"))).toBe("week");
    expect(defaultGroupBy(day("2026-01-01"), day("2026-07-02"))).toBe("week");
    expect(defaultGroupBy(day("2026-01-01"), day("2026-07-03"))).toBe("month");
    expect(resolveRange({ from: "2026-01-01", to: "2026-12-31" }).groupBy).toBe("month");
  });

  it("keeps an explicit groupBy", () => {
    expect(resolveRange({ from: "2026-01-01", to: "2026-12-31", groupBy: "day" }).groupBy).toBe("day");
  });

  it("answers 422 when from is after to", () => {
    const error = errorOf(() => resolveRange({ from: "2026-02-02", to: "2026-02-01" }));
    expect(error.status).toBe(422);
    expect(error.errors).toHaveProperty("from");
  });

  it("allows exactly 3 years and refuses anything longer", () => {
    expect(resolveRange({ from: "2023-01-01", to: "2025-12-31" }).groupBy).toBe("month");
    const error = errorOf(() => resolveRange({ from: "2023-01-01", to: "2026-01-01" }));
    expect(error.status).toBe(422);
    expect(error.errors).toHaveProperty("to");
  });

  it("validates the query params", () => {
    expect(rangeQuerySchema.safeParse({ from: "2026-02-30" }).success).toBe(false);
    expect(rangeQuerySchema.safeParse({ from: "02/01/2026" }).success).toBe(false);
    expect(rangeQuerySchema.safeParse({ groupBy: "year" }).success).toBe(false);
    expect(rangeQuerySchema.parse({ from: "", to: "2026-01-05", groupBy: "" })).toEqual({ to: "2026-01-05" });
  });
});

describe("periods", () => {
  it("labels weeks by their Monday and months as YYYY-MM", () => {
    expect(periodsOf({ fromDate: day("2026-11-25"), toDate: day("2026-12-09"), groupBy: "week" })).toEqual([
      "2026-11-23",
      "2026-11-30",
      "2026-12-07",
    ]);
    expect(periodsOf({ fromDate: day("2026-11-25"), toDate: day("2027-01-02"), groupBy: "month" })).toEqual([
      "2026-11",
      "2026-12",
      "2027-01",
    ]);
  });

  it("puts a timestamp in its local calendar day", () => {
    expect(periodOfTimestamp(new Date(2026, 10, 30, 23, 59), "day")).toBe("2026-11-30");
    expect(periodOfTimestamp(new Date(2026, 11, 6, 8), "week")).toBe("2026-11-30");
    expect(periodOfTimestamp(new Date(2026, 11, 1, 0, 1), "month")).toBe("2026-12");
  });

  it("fills every period with zeros", () => {
    const series = emptySeries({ fromDate: day("2026-12-01"), toDate: day("2026-12-03"), groupBy: "day" }, { count: 0, value: 0 });
    expect([...series.values()]).toEqual([
      { period: "2026-12-01", count: 0, value: 0 },
      { period: "2026-12-02", count: 0, value: 0 },
      { period: "2026-12-03", count: 0, value: 0 },
    ]);
  });
});
