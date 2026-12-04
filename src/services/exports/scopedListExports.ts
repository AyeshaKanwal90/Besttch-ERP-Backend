import { parseOrThrow } from "../../validators/validate";
import { listShipmentsQuerySchema } from "../../validators/shipments.validator";
import { listLeadsQuerySchema } from "../../validators/crmLeads.validator";
import { listContactsQuerySchema } from "../../validators/crmContacts.validator";
import { assertCanListArchived, can } from "../crmAccess";
import { listShipments } from "../shipments.service";
import { listLeads } from "../crmLeads.service";
import { listContacts } from "../crmContacts.service";
import { formatShipment } from "../shipmentFormat";
import { assertRowLimit, baseDocument, ExportDefinition, MAX_EXPORT_ROWS } from "./exportContext";

/**
 * Exports of the shipment, lead and contact lists. They go through the
 * list service with the caller as actor, so staff get exactly the rows
 * their list shows: the records assigned to them.
 */

const PAGE = { page: 1, perPage: MAX_EXPORT_ROWS };

const scope = (all: boolean) => [{ label: "Scope", value: all ? "All records" : "Assigned to you" }];

export const shipmentsExport: ExportDefinition = {
  view: ["shipments.view", "shipments.view.assigned"],
  financial: false,
  async build(ctx) {
    const { per_page: _perPage, page: _page, ...query } = parseOrThrow(listShipmentsQuerySchema, ctx.query);
    const { shipments, meta } = await listShipments(ctx.actor, { ...query, ...PAGE });
    assertRowLimit(meta.total);
    // Only internal users reach this export, so rows have the full shape.
    const rows = (shipments as ReturnType<typeof formatShipment>[]).map((s) => ({
      ...s,
      order: s.order.orderNumber,
      company: s.company.name,
      assignedTo: s.assignedTo?.name ?? "",
      isDelayed: s.isDelayed,
    }));
    return baseDocument(
      ctx,
      {
        name: "shipments",
        title: "Shipments",
        landscape: true,
        totals: [
          { label: "Shipments", value: rows.length, type: "number" },
          { label: "Delivered", value: rows.filter((s) => s.status === "delivered").length, type: "number" },
          { label: "Delayed", value: rows.filter((s) => s.isDelayed && s.status !== "delivered").length, type: "number" },
        ],
        tables: [
          {
            name: "Shipments",
            columns: [
              { header: "Shipment", key: "shipmentNumber", width: 16 },
              { header: "Order", key: "order", width: 15 },
              { header: "Company", key: "company", width: 22 },
              { header: "Status", key: "status", width: 10 },
              { header: "Carrier", key: "carrier", width: 12 },
              { header: "Tracking", key: "trackingNumber", width: 16 },
              { header: "Assigned to", key: "assignedTo", width: 16 },
              { header: "Delayed", key: "isDelayed", width: 8 },
              { header: "Expected", key: "expectedDeliveryAt", type: "date", width: 11 },
              { header: "Shipped", key: "shippedAt", type: "datetime", width: 16 },
              { header: "Delivered", key: "deliveredAt", type: "datetime", width: 16 },
              { header: "Items", key: "itemCount", type: "number", width: 7 },
            ],
            rows,
          },
        ],
      },
      { extraFilters: scope(can(ctx.actor, "shipments.view")) }
    );
  },
};

export const leadsExport: ExportDefinition = {
  view: ["crm.leads.view", "crm.leads.view.assigned"],
  financial: false,
  async build(ctx) {
    const { per_page: _perPage, page: _page, ...query } = parseOrThrow(listLeadsQuerySchema, ctx.query);
    assertCanListArchived(ctx.actor, query.archived, "crm.leads.manage");
    const { leads, meta } = await listLeads(ctx.actor, { ...query, ...PAGE });
    assertRowLimit(meta.total);
    return baseDocument(
      ctx,
      {
        name: "leads",
        title: "Leads",
        landscape: true,
        totals: [
          { label: "Leads", value: leads.length, type: "number" },
          { label: "Converted", value: leads.filter((lead) => lead.convertedAt).length, type: "number" },
        ],
        tables: [
          {
            name: "Leads",
            columns: [
              { header: "Name", key: "name", width: 20 },
              { header: "Email", key: "email", width: 24 },
              { header: "Phone", key: "phone", width: 14 },
              { header: "Company", key: "companyName", width: 20 },
              { header: "Service", key: "service", width: 16 },
              { header: "Source", key: "source", width: 10 },
              { header: "Status", key: "status", width: 10 },
              { header: "Assigned to", key: "assignedTo", width: 16 },
              { header: "Converted", key: "convertedAt", type: "datetime", width: 16 },
              { header: "Created", key: "createdAt", type: "datetime", width: 16 },
            ],
            rows: leads.map((lead) => ({ ...lead, assignedTo: lead.assignedTo?.name ?? "" })),
          },
        ],
      },
      { extraFilters: scope(can(ctx.actor, "crm.leads.view")) }
    );
  },
};

export const contactsExport: ExportDefinition = {
  view: ["crm.contacts.view", "crm.contacts.view.assigned"],
  financial: false,
  async build(ctx) {
    const { per_page: _perPage, page: _page, ...query } = parseOrThrow(listContactsQuerySchema, ctx.query);
    assertCanListArchived(ctx.actor, query.archived, "crm.contacts.manage");
    const { contacts, meta } = await listContacts(ctx.actor, { ...query, ...PAGE });
    assertRowLimit(meta.total);
    return baseDocument(
      ctx,
      {
        name: "contacts",
        title: "Contacts",
        landscape: true,
        totals: [{ label: "Contacts", value: contacts.length, type: "number" }],
        tables: [
          {
            name: "Contacts",
            columns: [
              { header: "Name", key: "fullName", width: 22 },
              { header: "Email", key: "email", width: 26 },
              { header: "Phone", key: "phone", width: 14 },
              { header: "Job title", key: "jobTitle", width: 16 },
              { header: "Company", key: "company", width: 22 },
              { header: "Owner", key: "owner", width: 16 },
              { header: "Deals", key: "dealCount", type: "number", width: 7 },
              { header: "Open tasks", key: "openTaskCount", type: "number", width: 9 },
              { header: "Created", key: "createdAt", type: "datetime", width: 16 },
            ],
            rows: contacts.map((contact) => ({
              ...contact,
              company: contact.company?.name ?? "",
              owner: contact.owner?.name ?? "",
            })),
          },
        ],
      },
      { extraFilters: scope(can(ctx.actor, "crm.contacts.view")) }
    );
  },
};
