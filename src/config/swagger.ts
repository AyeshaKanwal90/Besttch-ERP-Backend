import swaggerJsdoc from "swagger-jsdoc";

export const swaggerOptions: swaggerJsdoc.Options = {
  definition: {
    openapi: "3.0.0",

    info: {
      title: "Luggage Storage API",
      version: "1.0.0",
      description: "API documentation for the Luggage Storage backend",
    },

    servers: [
      {
        url: "/api",
        description: "API Server",
      },
    ],

    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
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
