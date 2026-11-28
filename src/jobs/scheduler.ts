import { env } from "../config/env";
import { markOverdueInvoices } from "./overdueInvoices";

/** Hour of day (server time) for the nightly jobs. */
const RUN_AT_HOUR = 1;

/** Milliseconds from `now` until the next RUN_AT_HOUR:00 server time. */
export function msUntilNextRun(now = new Date()): number {
  const next = new Date(now);
  next.setHours(RUN_AT_HOUR, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

let timer: NodeJS.Timeout | null = null;

async function runNightly() {
  try {
    const changed = await markOverdueInvoices();
    console.log(`[jobs] overdue invoices: ${changed} marked overdue`);
  } catch (err) {
    console.error("[jobs] overdue invoices failed", err);
  }
}

/**
 * Runs the nightly jobs at 01:00 server time. Re-arms after every run
 * (so daylight saving changes don't drift it). Off under NODE_ENV=test.
 */
export function startScheduler() {
  if (env.nodeEnv === "test" || timer) return;

  const arm = () => {
    timer = setTimeout(async () => {
      await runNightly();
      arm();
    }, msUntilNextRun());
    timer.unref();
  };
  arm();
}

export function stopScheduler() {
  if (timer) clearTimeout(timer);
  timer = null;
}
