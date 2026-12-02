import { Prisma } from "@prisma/client";

export type NumberPrefix = "ORD" | "INV" | "SHP" | "REQ";

/**
 * Takes the next number for `prefix` and `year`, e.g. "INV-2026-0007" or "SHP-2026-0001".
 *
 * Must run inside the transaction that stores the number. The upsert
 * locks the sequence row until that transaction ends, so concurrent
 * callers get consecutive numbers, and a rollback undoes the increment:
 * numbering stays gap-free.
 */
export async function nextNumber(tx: Prisma.TransactionClient, prefix: NumberPrefix, year: number): Promise<string> {
  const key = `${prefix}-${year}`;
  const rows = await tx.$queryRaw<{ last_value: number }[]>`
    INSERT INTO number_sequences (key, last_value) VALUES (${key}, 1)
    ON CONFLICT (key) DO UPDATE SET last_value = number_sequences.last_value + 1
    RETURNING last_value
  `;
  return `${key}-${String(Number(rows[0].last_value)).padStart(4, "0")}`;
}
