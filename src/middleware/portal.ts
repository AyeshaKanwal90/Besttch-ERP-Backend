import { NextFunction, Request, Response } from "express";
import { ROLES } from "../constants/roles";
import { ApiError } from "../utils/ApiError";
import { PORTAL_CLIENTS_ONLY_MESSAGE, PortalContext, resolvePortalContext } from "../services/portalAccess";

/**
 * Client portal guards. Must run after requireAuth.
 *
 *   requireClient         the user's role is `client` (anyone else: 403)
 *   requirePortalCompany  the client is linked to a company; stores the
 *                         scope on req.portal (otherwise 403 PORTAL_NOT_LINKED)
 */
export function requireClient(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) {
    next(ApiError.unauthorized());
    return;
  }
  next(req.user.roleName === ROLES.CLIENT ? undefined : ApiError.forbidden(PORTAL_CLIENTS_ONLY_MESSAGE));
}

export function requirePortalCompany(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) {
    next(ApiError.unauthorized());
    return;
  }
  resolvePortalContext(req.user.id)
    .then((context) => {
      req.portal = context;
      next();
    })
    .catch(next);
}

/** The scope set by requirePortalCompany. Throws if the guard didn't run. */
export function portalContext(req: Request): PortalContext {
  if (!req.portal) throw ApiError.forbidden(PORTAL_CLIENTS_ONLY_MESSAGE);
  return req.portal;
}

/** Shorthand for the company every portal service is scoped to. */
export function portalCompanyId(req: Request): number {
  return portalContext(req).companyId;
}
