import { parseOrThrow } from "../../validators/validate";
import { listInvoicesQuerySchema } from "../../validators/invoices.validator";
import { listOrdersQuerySchema } from "../../validators/orders.validator";
import { listProductsQuerySchema } from "../../validators/products.validator";
import { sumMoney } from "../../utils/money";
import { listInvoices } from "../invoices.service";
import { listOrders } from "../orders.service";
import { listProducts } from "../products.service";
import { stockByWarehouse } from "../inventoryReports.service";
import { assertRowLimit, baseDocument, ExportDefinition, MAX_EXPORT_ROWS } from "./exportContext";
import { ExportColumn } from "./exportDocument";

/**
 * Exports of the invoice, order and product lists. Each parses the query
 * with the list's own schema and loads the rows with the list's own
 * service function (first page of up to MAX_EXPORT_ROWS rows).
 */

const PAGE = { page: 1, perPage: MAX_EXPORT_ROWS };

export const invoicesExport: ExportDefinition = {
  view: ["invoices.view"],
  financial: true,
  async build(ctx) {
    const { per_page: _perPage, page: _page, ...query } = parseOrThrow(listInvoicesQuerySchema, ctx.query);
    const { invoices, meta } = await listInvoices({ ...query, ...PAGE });
    assertRowLimit(meta.total);
    return baseDocument(ctx, {
      name: "invoices",
      title: "Invoices",
      landscape: true,
      totals: [
        { label: "Invoices", value: invoices.length, type: "number" },
        { label: "Total", value: sumMoney(invoices.map((i) => i.total)).toNumber(), type: "money" },
        { label: "Paid", value: sumMoney(invoices.map((i) => i.amountPaid)).toNumber(), type: "money" },
        { label: "Due", value: sumMoney(invoices.map((i) => i.amountDue)).toNumber(), type: "money" },
      ],
      tables: [
        {
          name: "Invoices",
          columns: [
            { header: "Number", key: "number", width: 16 },
            { header: "Company", key: "company", width: 26 },
            { header: "Order", key: "order", width: 16 },
            { header: "Status", key: "status", width: 11 },
            { header: "Issue date", key: "issueDate", type: "date", width: 12 },
            { header: "Due date", key: "dueDate", type: "date", width: 12 },
            { header: "Subtotal", key: "subtotal", type: "money", width: 13 },
            { header: "Tax", key: "tax", type: "money", width: 11 },
            { header: "Total", key: "total", type: "money", width: 13 },
            { header: "Paid", key: "amountPaid", type: "money", width: 13 },
            { header: "Due", key: "amountDue", type: "money", width: 13 },
          ],
          rows: invoices.map((invoice) => ({
            ...invoice,
            number: invoice.number ?? `Draft #${invoice.id}`,
            company: invoice.company.name,
            order: invoice.order?.orderNumber ?? "",
          })),
        },
      ],
    });
  },
};

export const ordersExport: ExportDefinition = {
  view: ["orders.view"],
  financial: true,
  async build(ctx) {
    const { per_page: _perPage, page: _page, ...query } = parseOrThrow(listOrdersQuerySchema, ctx.query);
    const { orders, meta } = await listOrders({ ...query, ...PAGE });
    assertRowLimit(meta.total);
    return baseDocument(ctx, {
      name: "orders",
      title: "Orders",
      landscape: true,
      totals: [
        { label: "Orders", value: orders.length, type: "number" },
        { label: "Subtotal", value: sumMoney(orders.map((o) => o.subtotal)).toNumber(), type: "money" },
      ],
      tables: [
        {
          name: "Orders",
          columns: [
            { header: "Order", key: "orderNumber", width: 16 },
            { header: "Company", key: "company", width: 24 },
            { header: "Contact", key: "contact", width: 20 },
            { header: "Status", key: "status", width: 11 },
            { header: "Lines", key: "lineCount", type: "number", width: 8 },
            { header: "Subtotal", key: "subtotal", type: "money", width: 13 },
            { header: "Invoice", key: "invoice", width: 16 },
            { header: "Shipment", key: "shipment", width: 16 },
            { header: "Created", key: "createdAt", type: "datetime", width: 17 },
          ],
          rows: orders.map((order) => ({
            ...order,
            company: order.company.name,
            contact: order.contact?.fullName ?? "",
            invoice: order.invoice ? order.invoice.number ?? `Draft #${order.invoice.id}` : "",
            shipment: order.shipment?.shipmentNumber ?? "",
          })),
        },
      ],
    });
  },
};

export const inventoryExport: ExportDefinition = {
  view: ["products.view"],
  financial: false,
  async build(ctx) {
    const query = parseOrThrow(listProductsQuerySchema.extend({ warehouseId: listProductsQuerySchema.shape.categoryId }), ctx.query);
    const { products, meta } = await listProducts({
      search: query.search,
      categoryId: query.categoryId,
      lowStock: query.lowStock,
      ...PAGE,
    });
    assertRowLimit(meta.total);

    const perWarehouse = await stockByWarehouse(products.map((p) => p.id as number));
    // One stock column per warehouse holding any of these products (or just the chosen one).
    const warehouses = new Map<number, { id: number; name: string; code: string }>();
    for (const list of perWarehouse.values()) for (const { warehouse } of list) warehouses.set(warehouse.id, warehouse);
    const shown = [...warehouses.values()]
      .filter((w) => !query.warehouseId || w.id === query.warehouseId)
      .sort((a, b) => a.code.localeCompare(b.code));

    const columns: ExportColumn[] = [
      { header: "SKU", key: "sku", width: 14 },
      { header: "Barcode", key: "barcode", width: 16 },
      { header: "Product", key: "name", width: 28 },
      { header: "Category", key: "category", width: 16 },
      { header: "Unit price", key: "unitPrice", type: "money", width: 12 },
      { header: "Reorder level", key: "reorderLevel", type: "number", width: 12 },
      { header: "Total stock", key: "quantity", type: "number", width: 11 },
      { header: "Low stock", key: "lowStock", width: 10 },
      ...shown.map((w) => ({ header: `Stock ${w.code}`, key: `wh${w.id}`, type: "number" as const, width: 11 })),
    ];

    const rows = products.map((product) => {
      const stock = perWarehouse.get(product.id) ?? [];
      return {
        ...product,
        category: product.category?.name ?? "",
        unitPrice: Number(product.unitPrice ?? 0),
        ...Object.fromEntries(shown.map((w) => [`wh${w.id}`, stock.find((s) => s.warehouse.id === w.id)?.quantity ?? 0])),
      };
    });

    return baseDocument(ctx, {
      name: "inventory",
      title: "Inventory",
      landscape: true,
      totals: [
        { label: "Products", value: rows.length, type: "number" },
        { label: "Units in stock", value: rows.reduce((sum, row) => sum + (row.quantity as number), 0), type: "number" },
        { label: "Low stock", value: rows.filter((row) => row.lowStock).length, type: "number" },
      ],
      tables: [{ name: "Products", columns, rows }],
    });
  },
};
