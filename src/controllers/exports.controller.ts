import { Request, Response } from "express";
import { z } from "zod";
import { asyncHandler } from "../utils/asyncHandler";
import { parseOrThrow } from "../validators/validate";
import { crmActor } from "../services/crmAccess";
import { findExport, runExport } from "../services/exports";
import { EXPORT_FORMATS } from "../services/exports/exportDocument";

const formatSchema = z.object({ format: z.enum(EXPORT_FORMATS, { message: "Choose xlsx or pdf" }) });

export const download = asyncHandler(async (req: Request, res: Response) => {
  const actor = await crmActor(req);
  // Unknown export -> 404, not allowed -> 403, then the format and filters (422).
  const definition = findExport(String(req.params.name), actor);
  const { format } = parseOrThrow(formatSchema, req.query);
  const { format: _format, ...query } = req.query as Record<string, unknown>;

  const { body, contentType, fileName } = await runExport(definition, format, { actor, user: req.user!, query });
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  res.setHeader("Content-Length", body.length);
  res.status(200).end(body);
});
