jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { markOverdueInvoices } from "../src/jobs/overdueInvoices";
import { msUntilNextRun, startScheduler } from "../src/jobs/scheduler";
import { MockPrisma, resetErpMocks } from "./helpers/erp";

const db = prisma as unknown as MockPrisma;

beforeEach(() => resetErpMocks(db));

describe("markOverdueInvoices", () => {
  it("moves sent invoices past their due date to overdue with a history row", async () => {
    db.invoice.findMany.mockResolvedValue([{ id: 4 }, { id: 5 }]);
    // Invoice 5 was paid in the meantime.
    db.invoice.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    const changed = await markOverdueInvoices(new Date(2026, 10, 28, 1, 0, 0));

    expect(changed).toBe(1);
    const today = new Date(Date.UTC(2026, 10, 28));
    expect(db.invoice.findMany.mock.calls[0][0].where).toEqual({ status: "sent", dueDate: { lt: today } });
    expect(db.invoice.updateMany.mock.calls[0][0]).toEqual({
      where: { id: 4, status: "sent", dueDate: { lt: today } },
      data: { status: "overdue" },
    });
    expect(db.invoiceStatusHistory.create).toHaveBeenCalledTimes(1);
    expect(db.invoiceStatusHistory.create.mock.calls[0][0].data).toEqual({
      invoiceId: 4,
      fromStatus: "sent",
      toStatus: "overdue",
      note: "Past due date",
      userId: null,
    });
  });
});

describe("scheduler", () => {
  it("waits until the next 01:00 server time", () => {
    expect(msUntilNextRun(new Date(2026, 10, 28, 0, 30))).toBe(30 * 60 * 1000);
    expect(msUntilNextRun(new Date(2026, 10, 28, 1, 0))).toBe(24 * 60 * 60 * 1000);
  });

  it("stays off under NODE_ENV=test", () => {
    const spy = jest.spyOn(global, "setTimeout");
    startScheduler();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
