import { z } from "zod";
import { queryDateFrom, queryDateTo } from "./crm.validator";

export const reportSummaryQuerySchema = z.object({
  from: queryDateFrom,
  to: queryDateTo,
});
