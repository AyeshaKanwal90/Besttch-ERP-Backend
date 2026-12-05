import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import swaggerUi from "swagger-ui-express";

import { env } from "./config/env";
import { swaggerSpec } from "./config/swagger";
import apiRoutes from "./routes";

import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { requestContext } from "./utils/requestContext";

export function createApp() {
  const app = express();

  /*
   * Behind a reverse proxy (TRUST_PROXY), take the client IP from
   * X-Forwarded-For so rate limits, login events and the audit log see
   * the real client. Unset: no proxy is trusted.
   */
  if (env.trustProxy !== undefined) app.set("trust proxy", env.trustProxy);

  /*
   * Swagger
   *
   * Swagger is mounted before Helmet because Swagger UI can be affected
   * by Helmet's default Content Security Policy.
   */
  app.use(
    "/api-docs",
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
      explorer: true,
      swaggerOptions: {
        persistAuthorization: true,
        withCredentials: true,
      },
      customSiteTitle: "BestTech ERP API",
    })
  );

  /*
   * Raw Swagger JSON
   */
  app.get("/api-docs.json", (_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.send(swaggerSpec);
  });

  /*
   * Security
   */
  app.use(helmet());

  /*
   * Uploaded files (product images). Served read-only; the frontend runs
   * on another origin, so allow cross-origin embedding. Helmet's nosniff
   * stays on, so browsers won't treat an image as anything else.
   */
  app.use(
    "/uploads",
    (_req, res, next) => {
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      next();
    },
    express.static(env.uploadDir, { index: false, dotfiles: "deny", maxAge: "7d", fallthrough: false })
  );

  /*
   * CORS
   */
  app.use(
    cors({
      origin: env.corsOrigin,
      credentials: true,
      // Lets the frontend read download file names (invoice PDF, CSV export).
      exposedHeaders: ["Content-Disposition"],
    })
  );

  /*
   * Body parsers
   */
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  /*
   * Cookie parser
   */
  app.use(cookieParser());

  /*
   * Request context, read by the audit log. Mounted after the body
   * parsers on purpose (see utils/requestContext).
   */
  app.use(requestContext);

  /*
   * Health check
   */
  app.get("/api/health", (_req, res) => {
    res.status(200).json({
      success: true,
      data: {
        status: "ok",
      },
    });
  });

  /*
   * Main API routes
   */
  app.use("/api", apiRoutes);

  /*
   * 404 handler
   */
  app.use(notFoundHandler);

  /*
   * Global error handler
   */
  app.use(errorHandler);

  return app;
}
