jest.mock("../src/config/prisma", () => require("./helpers/erp").erpPrismaMock());

import { prisma } from "../src/config/prisma";
import { getSupportStats } from "../src/services/supportTickets.service";
import { MockPrisma, resetErpMocks } from "./helpers/erp";

const db = prisma as unknown as MockPrisma;

beforeEach(() => resetErpMocks(db));

describe("dashboard support block", () => {
  it("counts open and answered requests for support.view", async () => {
    db.supportTicket.count.mockResolvedValueOnce(3).mockResolvedValueOnce(2);

    expect(await getSupportStats(new Set(["dashboard.view", "support.view"]))).toEqual({ open: 3, answered: 2 });
    expect(db.supportTicket.count.mock.calls.map((call) => call[0].where)).toEqual([{ status: "open" }, { status: "answered" }]);
  });

  it("is null without support.view", async () => {
    expect(await getSupportStats(new Set(["dashboard.view", "support.reply"]))).toBeNull();
    expect(db.supportTicket.count).not.toHaveBeenCalled();
  });
});
