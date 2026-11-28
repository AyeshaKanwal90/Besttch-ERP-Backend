import { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

export type ActivityLink = { leadId: number } | { dealId: number };

/** System entry written when a lead's status or a deal's stage changes. */
export async function logStatusChange(
  tx: Tx,
  link: ActivityLink,
  change: { from: string; to: string; userId: number | null }
) {
  const what = "leadId" in link ? "Status" : "Stage";
  await tx.activity.create({
    data: {
      ...link,
      type: "status_change",
      body: `${what} changed from ${change.from} to ${change.to}`,
      userId: change.userId,
      meta: { from: change.from, to: change.to },
    },
  });
}
