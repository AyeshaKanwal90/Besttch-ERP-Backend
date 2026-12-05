import swaggerJsdoc from "swagger-jsdoc";

export const swaggerOptions: swaggerJsdoc.Options = {
  definition: {
    openapi: "3.0.0",

    info: {
      title: "BestTech ERP API",
      version: "1.0.0",
      description:
        "REST API of BestTech ERP Core: users and roles, inventory, CRM, orders, invoices and accounts, logistics, " +
        "the client portal and support inbox, reports and Excel/PDF exports, settings and the audit log. " +
        "Every path is under /api. Log in with POST /auth/login; the session is an httpOnly cookie sent with " +
        "each request. Endpoints check the caller's role permissions and answer 401 without a session, 403 " +
        "without the permission and 422 with field errors for invalid input.",
    },

    servers: [
      {
        url: "/api",
        description: "API Server",
      },
    ],

    components: {
      securitySchemes: {
        // The login cookie (COOKIE_NAME, default besttech_token) set by POST /auth/login.
        cookieAuth: {
          type: "apiKey",
          in: "cookie",
          name: "besttech_token",
        },
      },
    },

    tags: [
      {
        name: "Users",
        description: "User management",
      },
      {
        name: "Authentication",
        description: "Authentication endpoints",
      },
      {
        name: "Roles",
        description: "Role management",
      },
      {
        name: "Dashboard",
        description: "Dashboard endpoints",
      },

      {
        name: "Products",
        description: "Product management",
      },
      {
        name: "Items",
        description: "Individual inventory item management",
      },
      {
        name: "Warehouses",
        description: "Warehouse management",
      },
      {
        name: "Categories",
        description: "Product categories",
      },
      {
        name: "Stock Movements",
        description: "Append-only history of every stock change",
      },
      {
        name: "Stock Adjustments",
        description: "Bulk receive, damage, return and correction requests with approval",
      },
      {
        name: "Inventory Reports",
        description: "Low stock and stock valuation",
      },
      {
        name: "CRM",
        description: "Companies, contacts, leads, deals, tasks, activities and CRM reports",
      },
      {
        name: "Settings",
        description:
          "Business settings (company details, currency, tax, invoice prefix, logo) and system settings (mail sender, support inbox, portal invitations)",
      },
      {
        name: "Orders",
        description: "Sales orders: confirm against stock, fulfil (marks items sold), cancel",
      },
      {
        name: "Invoices",
        description: "Invoices, payments, PDF and email, CSV export",
      },
      {
        name: "Accounts",
        description: "Invoiced, paid and outstanding balances",
      },
      {
        name: "Logistics",
        description: "Shipments, the fulfilment board, delays, timelines and shipment reports",
      },
      {
        name: "Client portal",
        description: "The client's own company: invoices, orders, shipments, profile and support requests",
      },
      {
        name: "Support",
        description: "The internal support inbox: client requests, replies and closing",
      },
      {
        name: "Reports",
        description: "Revenue, orders and stock reports, and Excel/PDF exports of reports, lists and the audit log",
      },
      {
        name: "Audit log",
        description: "Append-only record of sensitive changes (super admin only)",
      },
      {
        name: "Health",
        description: "Server health",
      },
    ],

    paths: {
      "/health": {
        get: {
          tags: ["Health"],
          summary: "Check API health",
          responses: {
            "200": {
              description: "API is running",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      success: {
                        type: "boolean",
                        example: true,
                      },
                      data: {
                        type: "object",
                        properties: {
                          status: {
                            type: "string",
                            example: "ok",
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },

  apis: ["./src/routes/*.ts", "./src/routes/**/*.ts"],
};

export const swaggerSpec = swaggerJsdoc(swaggerOptions);
