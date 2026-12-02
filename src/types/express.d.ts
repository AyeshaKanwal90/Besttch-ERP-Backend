import type { PortalContext } from "../services/portalAccess";

export interface AuthUser {
  id: number;
  email: string;
  roleId: number;
  roleName: string;
  // Must match users.token_version or the session is rejected.
  tokenVersion: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      // Set by requirePortalCompany on /api/portal routes.
      portal?: PortalContext;
    }
  }
}

export {};
