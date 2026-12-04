import { ROLES } from "./roles";

/**
 * Every permission the system knows about, taken from the screen-by-screen
 * permissions matrix in the requirements doc (section 5).
 *
 * Naming: `<area>.<action>`. Where the matrix gives a role a narrower view
 * of the same screen, the permission carries a scope suffix:
 *   .assigned - only records assigned to the user (staff)
 *   .own      - only the user's own records (client portal)
 *
 * The `.own` permissions are the client portal's: they only ever apply to
 * the company of the CRM contact linked to the client user.
 */
export const PERMISSIONS = [
  // Dashboards
  { name: "dashboard.view", group: "Dashboards", description: "View the admin dashboard (limited to assigned data for staff)" },
  { name: "dashboard.system", group: "Dashboards", description: "View the super admin system dashboard" },

  // Users, roles and settings
  { name: "users.view", group: "Users", description: "View users" },
  { name: "users.create", group: "Users", description: "Create users" },
  { name: "users.update", group: "Users", description: "Edit users" },
  { name: "users.manage_status", group: "Users", description: "Activate or deactivate users" },
  { name: "users.delete", group: "Users", description: "Archive (soft delete) users" },
  { name: "users.delete_permanent", group: "Users", description: "Permanently delete users" },
  { name: "roles.view", group: "Users", description: "View roles" },
  { name: "roles.manage", group: "Users", description: "Change role permissions" },
  { name: "settings.business", group: "Settings", description: "Manage business settings" },
  { name: "settings.system", group: "Settings", description: "Manage global system settings" },
  { name: "audit.view", group: "Settings", description: "View and export the audit log" },

  // CRM
  { name: "crm.contacts.view", group: "CRM", description: "View all contacts and companies" },
  { name: "crm.contacts.view.assigned", group: "CRM", description: "View assigned contacts" },
  { name: "crm.contacts.view.own", group: "CRM", description: "View own contact record and communication" },
  { name: "crm.contacts.manage", group: "CRM", description: "Create and edit any contact" },
  { name: "crm.contacts.manage.assigned", group: "CRM", description: "Edit notes and tasks on assigned contacts" },
  { name: "crm.leads.view", group: "CRM", description: "View all leads" },
  { name: "crm.leads.view.assigned", group: "CRM", description: "View assigned leads" },
  { name: "crm.leads.manage", group: "CRM", description: "Create and edit any lead" },
  { name: "crm.leads.manage.assigned", group: "CRM", description: "Update assigned leads" },
  { name: "crm.deals.view", group: "CRM", description: "View all deals and the full pipeline" },
  { name: "crm.deals.view.assigned", group: "CRM", description: "View assigned deals" },
  { name: "crm.deals.manage", group: "CRM", description: "Create, edit and move any deal" },
  { name: "crm.deals.move.assigned", group: "CRM", description: "Move assigned deals through the pipeline" },
  { name: "crm.tasks.view", group: "CRM", description: "View all CRM tasks" },
  { name: "crm.tasks.view.assigned", group: "CRM", description: "View tasks assigned to the user" },
  { name: "crm.tasks.manage", group: "CRM", description: "Create, assign, edit and delete any task" },
  { name: "crm.tasks.manage.assigned", group: "CRM", description: "Create tasks for yourself on records you can see; update and complete your own tasks" },
  { name: "crm.activities.create", group: "CRM", description: "Log calls, emails, meetings and notes on records you can see" },
  { name: "crm.reports.view", group: "CRM", description: "View all CRM reports" },
  { name: "crm.reports.view.team", group: "CRM", description: "View team CRM reports" },
  { name: "crm.delete_permanent", group: "CRM", description: "Permanently delete CRM records" },

  // Inventory
  { name: "products.view", group: "Inventory", description: "View products" },
  { name: "products.create", group: "Inventory", description: "Create products (including by scanning a new barcode)" },
  { name: "products.update", group: "Inventory", description: "Edit products" },
  { name: "products.delete", group: "Inventory", description: "Archive products" },
  { name: "categories.manage", group: "Inventory", description: "Create, edit and delete product categories" },
  { name: "warehouses.view", group: "Inventory", description: "View warehouses" },
  { name: "warehouses.create", group: "Inventory", description: "Create warehouses" },
  { name: "warehouses.update", group: "Inventory", description: "Edit warehouses" },
  { name: "warehouses.delete", group: "Inventory", description: "Deactivate warehouses" },
  { name: "items.view", group: "Inventory", description: "View stock items" },
  { name: "items.create", group: "Inventory", description: "Receive stock items (as a request for approval)" },
  { name: "items.create_direct", group: "Inventory", description: "Add items straight to stock without approval" },
  { name: "items.update", group: "Inventory", description: "Edit item details and move items between warehouses" },
  { name: "items.update_price", group: "Inventory", description: "Change item prices" },
  { name: "items.change_status", group: "Inventory", description: "Sell items, and request damage / removal / return" },
  { name: "items.change_status_direct", group: "Inventory", description: "Damage, remove and return items without approval" },
  { name: "stock_movements.view", group: "Inventory", description: "View stock movement history" },
  { name: "stock_adjustments.submit", group: "Inventory", description: "Submit stock adjustments" },
  { name: "stock_adjustments.approve", group: "Inventory", description: "Approve stock adjustments" },
  { name: "low_stock.view", group: "Inventory", description: "View low-stock alerts" },
  { name: "low_stock.manage", group: "Inventory", description: "Change reorder thresholds" },
  { name: "inventory_reports.view", group: "Inventory", description: "View and export stock valuation reports" },

  // Logistics
  { name: "shipments.view", group: "Logistics", description: "View all shipments" },
  { name: "shipments.view.assigned", group: "Logistics", description: "View assigned shipments" },
  { name: "shipments.view.own", group: "Logistics", description: "View own shipment status and tracking" },
  { name: "shipments.create", group: "Logistics", description: "Create shipments" },
  { name: "shipments.manage", group: "Logistics", description: "Edit, assign and delete any shipment, and move shipments back a step" },
  { name: "shipments.update_status", group: "Logistics", description: "Move shipments forward, flag delays and add notes (staff: assigned shipments only)" },
  { name: "fulfilment.view", group: "Logistics", description: "View the fulfilment board" },
  { name: "fulfilment.move", group: "Logistics", description: "Move shipments through fulfilment statuses" },
  { name: "shipment_reports.view", group: "Logistics", description: "View and export shipment reports" },
  { name: "shipment_reports.view.team", group: "Logistics", description: "View team shipment reports" },

  // ERP: orders, invoices and accounts
  { name: "orders.view", group: "ERP", description: "View orders" },
  { name: "orders.manage", group: "ERP", description: "Create and edit orders, confirm and cancel them" },
  { name: "orders.fulfil", group: "ERP", description: "Fulfil confirmed orders (marks items sold)" },
  { name: "invoices.view", group: "ERP", description: "View all invoices" },
  { name: "invoices.view.limited", group: "ERP", description: "View invoices without financial editing" },
  { name: "invoices.view.own", group: "ERP", description: "View own invoices" },
  { name: "invoices.manage", group: "ERP", description: "Create, edit, issue, send and cancel invoices" },
  { name: "invoices.mark_paid", group: "ERP", description: "Record payments and mark invoices as paid" },
  { name: "invoices.delete", group: "ERP", description: "Delete draft invoices" },
  { name: "accounts.view", group: "ERP", description: "View all account balances" },
  { name: "accounts.view.own", group: "ERP", description: "View own account" },
  { name: "erp_reports.view", group: "ERP", description: "View and export ERP reports" },

  // Reports
  { name: "exports.financial", group: "Reports", description: "Export financial data (revenue, orders, invoices, stock value)" },

  // Client portal
  { name: "support.create.own", group: "Client portal", description: "Submit inquiries and support messages" },
  { name: "invoices.download.own", group: "Client portal", description: "Download own invoices as PDF" },
  { name: "orders.view.own", group: "Client portal", description: "View own order history" },
  { name: "profile.update.own", group: "Client portal", description: "Update own profile and contact details" },

  // Support inbox
  { name: "support.view", group: "Support", description: "View the support inbox" },
  { name: "support.reply", group: "Support", description: "Reply to and close support requests" },
] as const;

export type PermissionName = (typeof PERMISSIONS)[number]["name"];

export const PERMISSION_NAMES: readonly PermissionName[] = PERMISSIONS.map((p) => p.name);

/**
 * Only super admins may ever hold these. The role-permissions endpoint
 * refuses to grant them to any other role.
 */
export const SUPER_ADMIN_ONLY_PERMISSIONS: readonly PermissionName[] = [
  "dashboard.system",
  "users.delete_permanent",
  "crm.delete_permanent",
  "roles.manage",
  "settings.system",
  "invoices.delete",
  "audit.view",
];

const SCOPED = /\.(assigned|own|team|limited)$/;

/**
 * Default mapping applied by the seed. Super admin always has every
 * permission (enforced in code, not just in the database).
 */
export const DEFAULT_ROLE_PERMISSIONS: Record<string, readonly PermissionName[]> = {
  [ROLES.SUPER_ADMIN]: PERMISSION_NAMES,

  // Everything except super-admin-only permissions; admins see all
  // records, so the scoped variants aren't needed.
  [ROLES.ADMIN]: PERMISSION_NAMES.filter(
    (name) => !SUPER_ADMIN_ONLY_PERMISSIONS.includes(name) && !SCOPED.test(name)
  ),

  [ROLES.STAFF]: [
    "dashboard.view",
    "crm.contacts.view.assigned",
    "crm.contacts.manage.assigned",
    "crm.leads.view.assigned",
    "crm.leads.manage.assigned",
    "crm.deals.view.assigned",
    "crm.deals.move.assigned",
    "crm.tasks.view.assigned",
    "crm.tasks.manage.assigned",
    "crm.activities.create",
    "crm.reports.view.team",
    "products.view",
    "warehouses.view",
    "items.view",
    "items.create",
    "items.update",
    "items.change_status",
    "stock_movements.view",
    "stock_adjustments.submit",
    "low_stock.view",
    "shipments.view.assigned",
    "shipments.update_status",
    "fulfilment.view",
    "fulfilment.move",
    "shipment_reports.view.team",
    "orders.view",
    "orders.fulfil",
    "invoices.view.limited",
    "support.view",
    "support.reply",
  ],

  // No CRM access: crm.contacts.view.own stays in the catalogue for the
  // future client portal but isn't granted by default.
  [ROLES.CLIENT]: [
    "shipments.view.own",
    "invoices.view.own",
    "accounts.view.own",
    "support.create.own",
    "invoices.download.own",
    "orders.view.own",
    "profile.update.own",
  ],
};
