import { AsyncLocalStorage } from "async_hooks";
import { NextFunction, Request, Response } from "express";

/**
 * The request being handled, available to code deeper down (the audit
 * log) without passing `req` through every service. Only set for HTTP
 * requests; jobs and scripts run without one.
 *
 * Mounted after the body parsers: stream-based middleware (body parsing,
 * multer) can resume in another async context, so routes that run multer
 * pass `req` to the audit helper explicitly.
 */
const storage = new AsyncLocalStorage<{ req: Request }>();

export function requestContext(req: Request, _res: Response, next: NextFunction) {
  storage.run({ req }, next);
}

export function currentRequest(): Request | undefined {
  return storage.getStore()?.req;
}
