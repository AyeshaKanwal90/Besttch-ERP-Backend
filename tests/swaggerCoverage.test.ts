import request from "supertest";
import swaggerJsdoc from "swagger-jsdoc";
import { createApp } from "../src/app";
import { swaggerOptions } from "../src/config/swagger";

/**
 * Every Express route must be documented in the OpenAPI spec, with tags,
 * a summary, responses, its path parameters and (for writes) a body.
 * Routes are found by walking the app's router stack, so a new route
 * without an @openapi block fails here.
 */

type Spec = {
  servers: { url: string }[];
  tags: { name: string }[];
  paths: Record<string, Record<string, Operation>>;
};

type Operation = {
  tags?: string[];
  summary?: string;
  parameters?: { in: string; name: string }[];
  requestBody?: unknown;
  responses?: Record<string, unknown>;
};

type Layer = {
  name: string;
  regexp: RegExp & { fast_slash?: boolean };
  keys: { name: string }[];
  route?: { path: string; methods: Record<string, boolean> };
  handle: { stack?: Layer[] };
};

// What Express 4 compiles a router mount into: "/x" -> ^\/x\/?(?=\/|$),
// with each ":param" as (?:\/([^\/]+?)).
const MOUNT_END = "\\/?(?=\\/|$)";
const MOUNT_PARAM = "(?:\\/([^\\/]+?))";

function mountPath(layer: Layer) {
  if (layer.regexp.fast_slash) return "";
  let source = layer.regexp.source.replace(/^\^/, "");
  if (source.endsWith(MOUNT_END)) source = source.slice(0, -MOUNT_END.length);
  const parts = source.split(MOUNT_PARAM);
  source = parts.map((part, i) => (i === 0 ? part : `/:${layer.keys[i - 1].name}${part}`)).join("");
  return source.split("\\/").join("/");
}

function listRoutes(stack: Layer[], prefix = "", out: { method: string; path: string }[] = []) {
  for (const layer of stack) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) out.push({ method, path: prefix + layer.route.path });
    } else if (layer.name === "router" && layer.handle.stack) {
      listRoutes(layer.handle.stack, prefix + mountPath(layer), out);
    }
  }
  return out;
}

/** "/api/users/:id/" -> "/users/{id}", relative to the spec's "/api" server. */
function toSpecPath(path: string, base: string) {
  const openApi = path.replace(/:(\w+)/g, "{$1}").replace(/(.)\/$/, "$1");
  return openApi.startsWith(`${base}/`) ? openApi.slice(base.length) : null;
}

// Writes that take no body at all.
const NO_BODY = new Set([
  "post /auth/logout",
  "post /crm/companies/{id}/restore",
  "post /crm/contacts/{id}/restore",
  "post /crm/contacts/{id}/portal-user/resend",
  "post /crm/leads/{id}/restore",
  "post /crm/deals/{id}/restore",
  "post /crm/tasks/{id}/restore",
  "post /invoices/{id}/issue",
  "post /orders/{id}/confirm",
  "post /orders/{id}/invoice",
  "post /stock-adjustments/{id}/approve",
  "post /support/tickets/{id}/close",
  "post /support/tickets/{id}/reopen",
]);

const app = createApp();
const spec = swaggerJsdoc(swaggerOptions) as Spec;
const base = spec.servers[0].url;
const routes = listRoutes((app as unknown as { _router: { stack: Layer[] } })._router.stack)
  .map((route) => ({ method: route.method, path: toSpecPath(route.path, base) }))
  .filter((route): route is { method: string; path: string } => route.path !== null);

describe("OpenAPI coverage", () => {
  it("finds the app's routes", () => {
    expect(base).toBe("/api");
    expect(routes.length).toBeGreaterThan(150);
    expect(routes).toContainEqual({ method: "get", path: "/users/{id}" });
    expect(routes).toContainEqual({ method: "get", path: "/shipments/reports/summary" });
    expect(routes).toContainEqual({ method: "get", path: "/health" });
  });

  it("documents every route", () => {
    const missing = routes.filter((route) => !spec.paths[route.path]?.[route.method]).map((r) => `${r.method.toUpperCase()} ${r.path}`);
    expect(missing).toEqual([]);
  });

  it("documents no route that doesn't exist", () => {
    const known = new Set(routes.map((route) => `${route.method} ${route.path}`));
    const extra = Object.entries(spec.paths)
      .flatMap(([path, operations]) => Object.keys(operations).map((method) => `${method} ${path}`))
      .filter((key) => !known.has(key));
    expect(extra).toEqual([]);
  });

  it("gives every operation tags, a summary, responses, path params and a body", () => {
    const declaredTags = new Set(spec.tags.map((tag) => tag.name));
    const problems: string[] = [];
    for (const { method, path } of routes) {
      const op = spec.paths[path][method];
      const id = `${method.toUpperCase()} ${path}`;
      if (!op.tags?.length) problems.push(`${id}: no tags`);
      for (const tag of op.tags ?? []) if (!declaredTags.has(tag)) problems.push(`${id}: undeclared tag ${tag}`);
      if (!op.summary) problems.push(`${id}: no summary`);
      if (!op.responses || !Object.keys(op.responses).length) problems.push(`${id}: no responses`);
      for (const [, name] of path.matchAll(/\{(\w+)\}/g)) {
        if (!op.parameters?.some((p) => p.in === "path" && p.name === name)) problems.push(`${id}: path param ${name} undocumented`);
      }
      if (["post", "put", "patch"].includes(method) && !op.requestBody && !NO_BODY.has(`${method} ${path}`)) {
        problems.push(`${id}: no requestBody`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe("API docs routes", () => {
  it("serves the OpenAPI JSON", async () => {
    const res = await request(app).get("/api-docs.json");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.body.openapi).toBe("3.0.0");
    expect(res.body.info).toMatchObject({ title: "BestTech ERP API", version: "1.0.0" });
    expect(Object.keys(res.body.paths).length).toBeGreaterThan(100);
  });

  it("renders the Swagger UI", async () => {
    const res = await request(app).get("/api-docs/");
    expect(res.status).toBe(200);
    expect(res.text).toContain("swagger-ui");
  });
});
