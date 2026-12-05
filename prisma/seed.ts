import { randomUUID } from "crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS } from "../src/constants/permissions";
import { seedErpDemo } from "./seedErp";
import { seedLogisticsDemo } from "./seedLogistics";
import { seedPortalDemo } from "./seedPortal";

const prisma = new PrismaClient();

const ROLE_DEFS = [
  { name: "super_admin", displayName: "Super Admin", description: "Highest-level system owner. Full access to every module, user, and setting." },
  { name: "admin", displayName: "Admin", description: "Business manager. Manages clients, staff, CRM, inventory, logistics, invoices, and reports." },
  { name: "staff", displayName: "Staff", description: "Daily operational user with access to assigned work only." },
  { name: "client", displayName: "Client", description: "External client-portal user, limited to their own account, invoices, and orders." },
];

// Set SEED_RESET_PERMISSIONS=true to overwrite every role's permissions
// with the defaults. Otherwise changes made through the API are kept.
const RESET_PERMISSIONS = process.env.SEED_RESET_PERMISSIONS === "true";

// SEED_DEMO_USERS=false skips the sample staff and client users and the
// demo login events. The super admin is always created.
const DEMO_USERS = process.env.SEED_DEMO_USERS !== "false";

const FAKE_STAFF_NAMES = [
  "Amara Chen", "Diego Fernandez", "Priya Sharma", "Liam O'Connor", "Sofia Rossi",
];
const FAKE_CLIENT_NAMES = [
  "Grace Kim", "Noah Williams", "Fatima Al-Sayed", "Lucas Silva", "Emily Johnson",
];

async function main() {
  console.log("Seeding roles...");
  const roles: Record<string, { id: number }> = {};
  for (const def of ROLE_DEFS) {
    const role = await prisma.role.upsert({
      where: { name: def.name },
      update: { displayName: def.displayName, description: def.description },
      create: def,
    });
    roles[def.name] = role;
  }

  console.log("Seeding permissions...");
  const alreadySeeded = new Set(
    (await prisma.permission.findMany({ select: { name: true } })).map((p) => p.name)
  );
  const permissions: Record<string, { id: number }> = {};
  for (const { name, description } of PERMISSIONS) {
    permissions[name] = await prisma.permission.upsert({
      where: { name },
      update: { description },
      create: { name, description },
    });
  }

  // A role gets the full default set when it has nothing yet (fresh
  // database) or on an explicit reset. Otherwise it only picks up
  // defaults for permissions introduced by this run, so edits made by a
  // super admin through the API survive a re-seed.
  console.log("Seeding role_permission...");
  for (const [roleName, defaults] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    const roleId = roles[roleName].id;
    const existing = await prisma.rolePermission.count({ where: { roleId } });
    const applyAll = RESET_PERMISSIONS || existing === 0;

    if (RESET_PERMISSIONS) {
      await prisma.rolePermission.deleteMany({ where: { roleId } });
    }

    const toGrant = applyAll ? defaults : defaults.filter((name) => !alreadySeeded.has(name));
    if (toGrant.length) {
      await prisma.rolePermission.createMany({
        data: toGrant.map((name) => ({ roleId, permissionId: permissions[name].id })),
        skipDuplicates: true,
      });
    }

    console.log(`  ${roleName}: ${applyAll ? "defaults applied" : `${toGrant.length} new permission(s) granted`}`);
  }

  console.log("Seeding admin user...");
  const adminPassword = "Admin@123";
  const adminHash = await bcrypt.hash(adminPassword, 10);
  await prisma.user.upsert({
    where: { email: "admin@besttech.com" },
    update: {},
    create: {
      name: "System Administrator",
      email: "admin@besttech.com",
      password: adminHash,
      roleId: roles.super_admin.id,
      status: "active",
    },
  });

  if (DEMO_USERS) {
    await seedDemoUsers(roles);
  } else {
    console.log("Skipping the sample staff and client users (SEED_DEMO_USERS=false).");
  }

  if (process.env.SEED_DEMO_INVENTORY === "false") {
    console.log("Skipping inventory demo data (SEED_DEMO_INVENTORY=false).");
  } else {
    await seedInventoryDemo();
  }

  if (process.env.SEED_DEMO_CRM === "false") {
    console.log("Skipping CRM demo data (SEED_DEMO_CRM=false).");
  } else {
    await seedCrmDemo();
  }

  if (process.env.SEED_DEMO_ERP === "false") {
    console.log("Skipping ERP demo data (SEED_DEMO_ERP=false).");
  } else {
    await seedErpDemo(prisma);
  }

  if (process.env.SEED_DEMO_LOGISTICS === "false") {
    console.log("Skipping logistics demo data (SEED_DEMO_LOGISTICS=false).");
  } else {
    await seedLogisticsDemo(prisma);
  }

  if (process.env.SEED_DEMO_PORTAL === "false") {
    console.log("Skipping client portal demo data (SEED_DEMO_PORTAL=false).");
  } else {
    await seedPortalDemo(prisma);
  }

  if (DEMO_USERS) await seedLoginEvents();

  console.log("\nSeed complete.\n");
  console.log("========================================");
  console.log(" Seeded admin login");
  console.log(" Email:    admin@besttech.com");
  console.log(` Password: ${adminPassword}`);
  console.log("========================================");
  console.warn(" WARNING: the super admin starts with this well-known default password.");
  console.warn(" Log in and change it straight away on the profile page (PUT /api/auth/me),");
  console.warn(" before anyone else can reach the API.");
  console.log("========================================");
  if (DEMO_USERS) {
    console.log(" Sample staff/client users password: Password@123");
    console.log(" Portal clients: noah.williams@clientmail.com (Initech), fatima.al.sayed@clientmail.com (Northwind)\n");
  } else {
    console.log(" No sample staff or client users were created (SEED_DEMO_USERS=false).\n");
  }
}

/** The sample staff and client users (SEED_DEMO_USERS). Existing users are left as they are. */
async function seedDemoUsers(roles: Record<string, { id: number }>) {
  console.log("Seeding sample staff and client users...");
  const samplePassword = await bcrypt.hash("Password@123", 10);

  for (const [i, name] of FAKE_STAFF_NAMES.entries()) {
    const email = `${slugify(name)}@besttech.com`;
    await prisma.user.upsert({
      where: { email },
      update: {},
      create: {
        name,
        email,
        password: samplePassword,
        roleId: roles.staff.id,
        status: i % 4 === 0 ? "inactive" : "active",
        phone: `+1-555-01${10 + i}`,
      },
    });
  }

  for (const [i, name] of FAKE_CLIENT_NAMES.entries()) {
    const email = `${slugify(name)}@clientmail.com`;
    await prisma.user.upsert({
      where: { email },
      update: {},
      create: {
        name,
        email,
        password: samplePassword,
        roleId: roles.client.id,
        status: i % 5 === 0 ? "inactive" : "active",
        phone: `+1-555-02${10 + i}`,
      },
    });
  }
}

function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "");
}

const DAY_MS = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS);

/**
 * A few past login attempts (successful and failed) so the super admin
 * dashboard has something to show. Only runs when there are none yet.
 */
async function seedLoginEvents() {
  if ((await prisma.loginEvent.count()) > 0) return;
  console.log("Seeding demo login events...");
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
  const browser = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0";
  const attempts: [string, boolean, number, string][] = [
    ["admin@besttech.com", true, 30, "10.0.0.5"],
    ["diego.fernandez@besttech.com", false, 20.1, "10.0.0.21"],
    ["diego.fernandez@besttech.com", true, 20, "10.0.0.21"],
    ["noah.williams@clientmail.com", true, 6, "203.0.113.40"],
    ["unknown.person@example.com", false, 3, "198.51.100.7"],
    ["admin@besttech.com", false, 1.5, "198.51.100.7"],
    ["admin@besttech.com", true, 1, "10.0.0.5"],
  ];
  for (const [email, success, hours, ip] of attempts) {
    await prisma.loginEvent.create({
      data: { email, success, ip, userAgent: browser, at: hoursAgo(hours), userId: await userIdByEmail(email) },
    });
  }
}

async function userIdByEmail(email: string) {
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  return user?.id ?? null;
}

/**
 * Two warehouses, three categories and six products with stock. Items are
 * received the way the app does it (one item plus one "receive" stock
 * movement per unit), so movements, stock levels and valuation all work.
 * Exactly one product (the monitor) sits at its reorder level, so the
 * low-stock list has something to show. Only runs on an empty catalogue.
 */
async function seedInventoryDemo() {
  const [products, warehouses, categories] = await Promise.all([
    prisma.product.count(),
    prisma.warehouse.count(),
    prisma.category.count(),
  ]);
  if (products || warehouses || categories) {
    console.log("Inventory already has data; skipping the inventory demo set.");
    return;
  }

  console.log("Seeding inventory demo data...");
  const adminId = await userIdByEmail("admin@besttech.com");

  await prisma.$transaction(async (tx) => {
    const main = await tx.warehouse.create({
      data: { name: "Main Warehouse", code: "MAIN", address: "12 Industrial Park Road, Springfield" },
    });
    const store = await tx.warehouse.create({
      data: { name: "Downtown Store", code: "DTWN", address: "48 Market Street, Springfield" },
    });

    const computers = await tx.category.create({ data: { name: "Computers", slug: "computers" } });
    const laptops = await tx.category.create({ data: { name: "Laptops", slug: "laptops", parentId: computers.id } });
    const accessories = await tx.category.create({ data: { name: "Accessories", slug: "accessories" } });

    const catalogue = [
      { sku: "LAP-DL5440", barcode: "880000000011", name: "Dell Latitude 5440 Laptop", categoryId: laptops.id, unitPrice: 1149, reorderLevel: 3, serial: "DL5440", stock: [[main.id, 5], [store.id, 2]] },
      { sku: "LAP-TPE14", barcode: "880000000028", name: "Lenovo ThinkPad E14", categoryId: laptops.id, unitPrice: 1049, reorderLevel: 2, serial: "TPE14", stock: [[main.id, 3], [store.id, 1]] },
      { sku: "DSK-HP400", barcode: "880000000035", name: "HP ProDesk 400 Desktop", categoryId: computers.id, unitPrice: 799, reorderLevel: 2, serial: "HP400", stock: [[main.id, 4]] },
      { sku: "ACC-MXM3S", barcode: "880000000042", name: "Logitech MX Master 3S Mouse", categoryId: accessories.id, unitPrice: 99, reorderLevel: 5, serial: null, stock: [[main.id, 8], [store.id, 4]] },
      // 3 in stock against a reorder level of 4: the low-stock example.
      { sku: "ACC-P2723", barcode: "880000000059", name: "Dell 27\" Monitor P2723D", categoryId: accessories.id, unitPrice: 329, reorderLevel: 4, serial: "P2723", stock: [[main.id, 2], [store.id, 1]] },
      { sku: "ACC-DOCK", barcode: "880000000066", name: "USB-C Docking Station", categoryId: accessories.id, unitPrice: 189, reorderLevel: 0, serial: null, stock: [[main.id, 6]] },
    ] as const;

    for (const entry of catalogue) {
      const product = await tx.product.create({
        data: {
          sku: entry.sku,
          barcode: entry.barcode,
          name: entry.name,
          unit: "piece",
          categoryId: entry.categoryId,
          unitPrice: entry.unitPrice,
          reorderLevel: entry.reorderLevel,
        },
      });

      let unit = 0;
      for (const [warehouseId, count] of entry.stock) {
        for (let n = 0; n < count; n++) {
          unit += 1;
          const item = await tx.item.create({
            data: {
              itemCode: `BT-${randomUUID()}`,
              name: product.name,
              serialNumber: entry.serial ? `${entry.serial}-${String(unit).padStart(4, "0")}` : null,
              price: product.unitPrice,
              productId: product.id,
              warehouseId,
              status: "in_stock",
            },
          });
          await tx.stockMovement.create({
            data: {
              productId: product.id,
              warehouseId,
              itemId: item.id,
              type: "in",
              reason: "receive",
              quantity: 1,
              userId: adminId,
              reference: "opening-stock",
              note: "Opening stock",
            },
          });
        }
      }
    }
  }, { timeout: 60000 });

  console.log("  2 warehouses, 3 categories, 6 products with stock");
}

/**
 * A small CRM demo set: companies, contacts, leads across sources and
 * statuses, deals across the pipeline, tasks (some due today or overdue)
 * and timeline activities. Several records belong to Diego Fernandez
 * (staff) so staff scoping can be tried out. Only runs while every CRM
 * table is empty, so re-seeding never duplicates it.
 */
async function seedCrmDemo() {
  const counts = await Promise.all([
    prisma.company.count(),
    prisma.contact.count(),
    prisma.lead.count(),
    prisma.deal.count(),
    prisma.task.count(),
    prisma.activity.count(),
  ]);
  if (counts.some((count) => count > 0)) {
    console.log("CRM already has data; skipping the CRM demo set.");
    return;
  }

  const [adminId, diego, priya, liam, noah] = await Promise.all([
    userIdByEmail("admin@besttech.com"),
    userIdByEmail("diego.fernandez@besttech.com"),
    userIdByEmail("priya.sharma@besttech.com"),
    userIdByEmail("liam.o.connor@besttech.com"),
    userIdByEmail("noah.williams@clientmail.com"),
  ]);
  if (!adminId) {
    console.log("The super admin is missing; skipping the CRM demo set.");
    return;
  }
  console.log("Seeding CRM demo data...");
  // Without the demo staff (SEED_DEMO_USERS=false) records are left
  // unassigned and tasks, which need an assignee, go to the super admin.
  if (!diego || !priya || !liam) {
    console.log("  Demo staff users are missing; CRM demo records are left unassigned.");
  }
  const assignee = (id: number | null) => id ?? adminId;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const dueToday = new Date(today);
  dueToday.setHours(new Date().getHours() < 16 ? 17 : 23, 30, 0, 0);

  await prisma.$transaction(async (tx) => {
    const northwind = await tx.company.create({
      data: { name: "Northwind Traders", industry: "Retail", email: "office@northwind.example", phone: "+1-555-0300", address: "200 Harbour Way, Springfield", website: "https://northwind.example", ownerId: diego },
    });
    const globex = await tx.company.create({
      data: { name: "Globex Logistics", industry: "Logistics", email: "info@globex.example", phone: "+1-555-0310", address: "5 Freight Lane, Shelbyville", website: "https://globex.example", ownerId: priya },
    });
    const initech = await tx.company.create({
      data: { name: "Initech Solutions", industry: "Software", email: "hello@initech.example", phone: "+1-555-0320", website: "https://initech.example", notes: "Prefers quotes in PDF." },
    });

    const contact = (domain: string, data: Omit<Prisma.ContactUncheckedCreateInput, "email" | "phone">) =>
      tx.contact.create({
        data: {
          ...data,
          email: `${data.firstName}.${data.lastName}@${domain}`.toLowerCase(),
          phone: `+1-555-04${10 + data.firstName.length}`,
        },
      });

    const maria = await contact("northwind.example", { firstName: "Maria", lastName: "Lopez", jobTitle: "Purchasing Manager", companyId: northwind.id, ownerId: diego, notes: "Prefers email over calls." });
    const james = await contact("northwind.example", { firstName: "James", lastName: "Turner", jobTitle: "IT Director", companyId: northwind.id, ownerId: diego });
    const hannah = await contact("globex.example", { firstName: "Hannah", lastName: "Becker", jobTitle: "Operations Lead", companyId: globex.id, ownerId: priya });
    const omar = await contact("globex.example", { firstName: "Omar", lastName: "Haddad", jobTitle: "CFO", companyId: globex.id, ownerId: liam });
    const chloe = await contact("initech.example", { firstName: "Chloe", lastName: "Martin", jobTitle: "CTO", companyId: initech.id, ownerId: diego });
    // Linked to the client portal user Noah Williams.
    const noahContact = await contact("initech.example", { firstName: "Noah", lastName: "Williams", jobTitle: "Office Manager", companyId: initech.id, ownerId: null, userId: noah });

    const lead = (data: Prisma.LeadUncheckedCreateInput) => tx.lead.create({ data });

    const samLead = await lead({ name: "Sam Carter", email: "sam.carter@acme.example", phone: "+1-555-0501", companyName: "Acme Corp", service: "Managed IT support", message: "We have 25 staff and need ongoing IT support.", source: "website", status: "new", assignedToId: diego, createdAt: daysFromNow(-1) });
    const lilyLead = await lead({ name: "Lily Evans", email: "lily@brightside.example", companyName: "Brightside Dental", service: "Network setup", source: "referral", status: "contacted", assignedToId: diego, createdAt: daysFromNow(-4) });
    const tomLead = await lead({ name: "Tom Reed", email: "tom.reed@harbor.example", phone: "+1-555-0503", companyName: "Harbor Freight Co", service: "Barcode scanners", source: "phone", status: "qualified", assignedToId: priya, createdAt: daysFromNow(-9) });
    const anaLead = await lead({ name: "Ana Costa", email: "ana@sunrisebakery.example", companyName: "Sunrise Bakery", service: "Point of sale", source: "email", status: "new", assignedToId: null, createdAt: daysFromNow(-2) });
    const benLead = await lead({ name: "Ben Wright", email: "ben@peakfitness.example", companyName: "Peak Fitness", service: "Laptops", source: "social", status: "lost", lostReason: "Chose a cheaper provider", assignedToId: liam, createdAt: daysFromNow(-20) });
    await lead({ name: "Zoe Kim", email: "zoe@mapleaccounting.example", companyName: "Maple Accounting", service: "Cloud backup", source: "website", status: "qualified", assignedToId: diego, notes: "Wants a demo before the end of the month.", createdAt: daysFromNow(-6) });
    const mariaLead = await lead({ name: "Maria Lopez", email: maria.email, companyName: "Northwind Traders", service: "Laptop refresh", source: "referral", status: "won", assignedToId: diego, createdAt: daysFromNow(-30) });
    await lead({ name: "Kevin Shaw", email: "kevin@orbitmedia.example", companyName: "Orbit Media", service: "Website hosting", source: "other", status: "contacted", assignedToId: null, createdAt: daysFromNow(-3) });

    const deal = (data: Prisma.DealUncheckedCreateInput) => tx.deal.create({ data });

    const laptopDeal = await deal({ title: "Northwind Traders - Laptop refresh", value: 18500, stage: "won", position: 0, companyId: northwind.id, contactId: maria.id, leadId: mariaLead.id, assignedToId: diego, closedAt: daysFromNow(-10), createdAt: daysFromNow(-28) });
    const networkDeal = await deal({ title: "Northwind Traders - Network upgrade", value: 7200, stage: "qualified", position: 0, expectedCloseDate: daysFromNow(20), companyId: northwind.id, contactId: james.id, assignedToId: diego, createdAt: daysFromNow(-8) });
    const workstationDeal = await deal({ title: "Initech Solutions - Developer workstations", value: 15600, stage: "qualified", position: 1, expectedCloseDate: daysFromNow(35), companyId: initech.id, contactId: chloe.id, assignedToId: diego, createdAt: daysFromNow(-12) });
    const scannerDeal = await deal({ title: "Globex Logistics - Warehouse scanners", value: 12400, stage: "contacted", position: 0, expectedCloseDate: daysFromNow(45), companyId: globex.id, contactId: hannah.id, assignedToId: priya, createdAt: daysFromNow(-5) });
    await deal({ title: "Globex Logistics - Support contract", value: 4800, stage: "new", position: 0, companyId: globex.id, contactId: omar.id, assignedToId: liam, createdAt: daysFromNow(-2) });
    const backupDeal = await deal({ title: "Initech Solutions - Cloud backup", value: 3000, stage: "lost", position: 0, companyId: initech.id, contactId: noahContact.id, lostReason: "Postponed to next year", closedAt: daysFromNow(-15), createdAt: daysFromNow(-40) });

    await tx.lead.update({
      where: { id: mariaLead.id },
      data: { convertedContactId: maria.id, convertedDealId: laptopDeal.id, convertedAt: daysFromNow(-28) },
    });

    await tx.task.createMany({
      data: [
        { title: "Send the revised network quote", priority: "high", dueAt: dueToday, assignedToId: assignee(diego), createdById: adminId, dealId: networkDeal.id },
        { title: "Call Lily Evans back", description: "She asked for a callback about the network survey.", dueAt: daysFromNow(-1), assignedToId: assignee(diego), createdById: diego, leadId: lilyLead.id },
        { title: "Prepare the workstation demo", dueAt: daysFromNow(6), assignedToId: assignee(diego), createdById: adminId, dealId: workstationDeal.id },
        { title: "Check in after the laptop delivery", status: "done", completedAt: daysFromNow(-2), dueAt: daysFromNow(-3), assignedToId: assignee(diego), createdById: diego, contactId: maria.id },
        { title: "Book a site visit at Globex", dueAt: daysFromNow(3), assignedToId: assignee(priya), createdById: adminId, dealId: scannerDeal.id },
        { title: "Follow up with Ana Costa", priority: "low", dueAt: daysFromNow(-2), assignedToId: assignee(liam), createdById: adminId, leadId: anaLead.id },
      ],
    });

    await tx.activity.createMany({
      data: [
        { type: "note", body: "Referred by an existing client; looking to replace 40 laptops.", leadId: mariaLead.id, userId: diego, occurredAt: daysFromNow(-30) },
        { type: "status_change", body: "Status changed from new to won", meta: { from: "new", to: "won" }, leadId: mariaLead.id, userId: diego, occurredAt: daysFromNow(-28) },
        { type: "status_change", body: "Stage changed from qualified to won", meta: { from: "qualified", to: "won" }, dealId: laptopDeal.id, userId: diego, occurredAt: daysFromNow(-10) },
        { type: "call", body: "Discussed replacing the core switches before the holidays.", dealId: networkDeal.id, userId: diego, occurredAt: daysFromNow(-3) },
        { type: "meeting", body: "Site walkthrough of the main warehouse with Hannah.", contactId: hannah.id, userId: priya, occurredAt: daysFromNow(-4) },
        { type: "email", body: "Sent the service brochure and price list.", leadId: lilyLead.id, userId: diego, occurredAt: daysFromNow(-2) },
        { type: "call", body: "Tom confirmed the budget for 30 scanners.", leadId: tomLead.id, userId: priya, occurredAt: daysFromNow(-7) },
        { type: "status_change", body: "Status changed from contacted to lost", meta: { from: "contacted", to: "lost" }, leadId: benLead.id, userId: liam, occurredAt: daysFromNow(-12) },
        { type: "status_change", body: "Stage changed from qualified to lost", meta: { from: "qualified", to: "lost" }, dealId: backupDeal.id, userId: adminId, occurredAt: daysFromNow(-15) },
        { type: "note", body: "Annual IT budget is approved in January.", companyId: initech.id, userId: adminId, occurredAt: daysFromNow(-14) },
        { type: "note", body: "Came in through the website form.", leadId: samLead.id, userId: null, occurredAt: daysFromNow(-1) },
      ],
    });
  }, { timeout: 60000 });

  console.log("  3 companies, 6 contacts, 8 leads, 6 deals, 6 tasks, 11 activities");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
