/**
 * Runs the overdue-invoice job once: `npm run job:overdue`.
 */
import { prisma } from "../config/prisma";
import { markOverdueInvoices } from "./overdueInvoices";

markOverdueInvoices()
  .then((changed) => {
    console.log(`${changed} invoice(s) marked overdue`);
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
