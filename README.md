# BestTech ERP Core - backend API

The backend of BestTech ERP Core: users and roles, inventory (products,
items, warehouses, stock movements and adjustments), CRM, orders, invoices
and accounts, logistics, the client portal, the support inbox, reports and
Excel/PDF exports, business and system settings, and an audit log.

Node, Express and TypeScript, with Prisma on PostgreSQL. Tests use Jest and
Supertest; exports use exceljs and pdfkit.

## Repository layout

```
.
├── app.js                    # Plain CommonJS entry for Passenger/cPanel hosting (loads dist/server.js)
├── prisma/
│   ├── schema.prisma         # Database schema
│   ├── migrations/           # SQL migrations (applied with prisma migrate)
│   ├── seed.ts               # Roles, permissions, users and demo data
│   ├── seedErp.ts            # Demo orders, invoices and payments
│   ├── seedLogistics.ts      # Demo shipments
│   └── seedPortal.ts         # Demo client portal links and support requests
├── src/
│   ├── app.ts                # Express app factory (middleware, /api routes, Swagger)
│   ├── server.ts             # Starts the HTTP server and the nightly scheduler
│   ├── config/               # env.ts (environment), prisma.ts (client), swagger.ts (OpenAPI spec)
│   ├── constants/            # permissions.ts, roles.ts, currencies.ts
│   ├── routes/               # One router per area, mounted under /api in routes/index.ts
│   ├── controllers/          # Request parsing and responses
│   ├── services/             # Business logic and database access
│   │   └── exports/          # Excel/PDF exports: definitions, xlsxWriter.ts, pdfWriter.ts
│   ├── validators/           # zod schemas for bodies and query strings
│   ├── middleware/           # auth (sessions, permissions), portal, rate limits, uploads, errors
│   ├── jobs/                 # overdueInvoices.ts, runOverdue.ts (CLI), scheduler.ts (nightly)
│   ├── utils/                # ApiError, response helpers, dates, money, CSV, report ranges
│   └── types/                # Express request typing
└── tests/
    ├── *.test.ts             # Unit and route tests (Prisma mocked)
    ├── helpers/              # Mocks, fake sessions and fixtures for the unit tests
    └── integration/          # *.int.test.ts against a real Postgres database
```

## Requirements

- Node.js 20 LTS or newer (`engines` allows 18+) and npm
- Docker (for PostgreSQL 16), or any PostgreSQL 16 server

## Setup

1. Start PostgreSQL 16 in Docker. Pick your own user, password and database
   name and use the same values in `DATABASE_URL`:

   ```bash
   docker run -d --name besttech-pg \
     -e POSTGRES_USER=<user> \
     -e POSTGRES_PASSWORD=<password> \
     -e POSTGRES_DB=<database> \
     -p 5432:5432 \
     postgres:16
   ```

2. Create `.env` and edit it (at least `DATABASE_URL` and `JWT_SECRET`).
   Every variable is described in `.env.example`.

   ```bash
   cp .env.example .env
   ```

3. Install dependencies, apply the migrations and seed the database:

   ```bash
   npm ci
   npx prisma migrate deploy
   npm run prisma:seed
   ```

4. Run the API with hot reload:

   ```bash
   npm run dev
   ```

   It listens on `http://localhost:4000` (`PORT`). Health check:
   `GET /api/health`.

5. Production build:

   ```bash
   npm run build   # compiles to dist/
   npm start       # runs dist/server.js
   ```

### Seed data

`npm run prisma:seed` creates the four roles, every permission with the
default role mapping and the super admin (`admin@besttech.com` /
`Admin@123`). **Change that password straight away**; the seed prints a
warning to remind you. It also creates five sample staff users and five
sample client users unless `SEED_DEMO_USERS=false`. It is safe to re-run:
users are only created when missing, and role permissions edited through
the API are kept unless `SEED_RESET_PERMISSIONS=true`.

On an empty database it also adds demo data, each set only while its tables
are empty:

| Set | Contents | Skip with |
| --- | --- | --- |
| Users | Sample staff and client users, demo login events | `SEED_DEMO_USERS=false` |
| Inventory | Warehouses, categories, products with stock (one low on stock) | `SEED_DEMO_INVENTORY=false` |
| CRM | Companies, contacts, leads, deals, tasks and activities | `SEED_DEMO_CRM=false` |
| ERP | 5 orders, 6 invoices and payments (needs inventory and CRM) | `SEED_DEMO_ERP=false` |
| Logistics | 8 shipments across every status, 2 delayed (needs ERP) | `SEED_DEMO_LOGISTICS=false` |
| Portal | Two client users linked to companies, 2 support requests (needs users and CRM) | `SEED_DEMO_PORTAL=false` |

Without the demo users, CRM records and shipments are left unassigned and
CRM tasks go to the super admin. With every `SEED_DEMO_*` flag set to
`false` the seed creates only the roles, permissions and super admin.

## Demo logins

| Role | Email | Password |
| --- | --- | --- |
| Super admin | `admin@besttech.com` | `Admin@123` |
| Staff | `diego.fernandez@besttech.com`, `priya.sharma@besttech.com`, `liam.o.connor@besttech.com` | `Password@123` |
| Client (portal) | `noah.williams@clientmail.com` (Initech Solutions), `fatima.al.sayed@clientmail.com` (Northwind Traders) | `Password@123` |
| Client (no portal link) | `lucas.silva@clientmail.com`, `emily.johnson@clientmail.com` | `Password@123` |

`amara.chen@besttech.com`, `sofia.rossi@besttech.com` and
`grace.kim@clientmail.com` are seeded as inactive and cannot log in.
Several demo CRM records and shipments are assigned to Diego, so staff
scoping can be tried with his account.

The seed creates **no user with the admin role**. To try it, log in as the
super admin and create one on the Users page (`POST /api/users`).

Logins are rate limited to 5 attempts per minute per IP address.

### Behind a proxy

When the API runs behind a reverse proxy or load balancer (nginx,
Passenger, a cloud load balancer), set `TRUST_PROXY` (for example `1` for
one proxy in front) so the rate limits, login events and audit log see the
client's IP instead of the proxy's. Left empty, no proxy is trusted.

## Roles and permissions

| Role | Access |
| --- | --- |
| `super_admin` | Everything, always (enforced in code, so it can't be locked out) |
| `admin` | Everything except the super-admin-only permissions |
| `staff` | Day-to-day work on records assigned to them |
| `client` | The client portal for their own company only |

Permissions are named `<area>.<action>` and listed in
`src/constants/permissions.ts` with their group, description and default
role mapping. Scoped variants narrow what a role sees:

- `.assigned` / `.team` - only records assigned to the user (staff)
- `.own` - only the client's own company (portal)
- `.limited` - a reduced view (staff see invoices without financial editing)

Super-admin-only permissions (`dashboard.system`, `users.delete_permanent`,
`crm.delete_permanent`, `roles.manage`, `settings.system`, `invoices.delete`,
`audit.view`) can never be granted to another role. `exports.financial` is
needed on top of the view permission for financial exports. A super admin
edits the other roles' permissions on the Roles & Permissions page
(`/api/roles`); routes check them with `requirePermission` in
`src/middleware/auth.ts`. Role permissions are cached for a minute, and the
cache is cleared when they change through the API.

Sessions are a JWT in an httpOnly cookie (`COOKIE_NAME`), set by
`POST /api/auth/login`.

## API documentation

Swagger UI: `http://localhost:4000/api-docs`. The raw OpenAPI JSON is at
`http://localhost:4000/api-docs.json`. The spec is built from the
`@openapi` blocks in `src/routes/*.ts`; `tests/swaggerCoverage.test.ts`
fails when a route is missing from it or lacks tags, parameters, a body or
responses.

## Uploads

Product images and the company logo are stored on local disk under
`UPLOAD_DIR` (default `uploads/`, git-ignored) in `products/` and
`branding/`, and served read-only at `/uploads`. Public links are built
from `PUBLIC_API_URL`. Files are checked by their bytes, not just the
declared type: product images may be JPEG, PNG, WebP or GIF up to 2 MB; the
logo PNG, JPEG or WebP up to 1 MB. The logo is drawn on invoice and report
PDFs (PNG and JPEG only; PDFKit can't embed WebP).

## Email

With `SMTP_HOST` set, mail (password reset links, invoices, portal
invitations, support notifications, the test email) is sent through SMTP
(`SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`). Without it, each
message is written to the server console instead, so every flow works
locally. The sender defaults to `MAIL_FROM`; a super admin can override the
sender and the support inbox under System settings
(`/api/settings/system`) and send a test email from there.

## Audit log

Sensitive changes are recorded in the append-only `audit_logs` table: role
permission changes, user management, invoice status changes and payments,
stock adjustment approvals, portal access, settings changes, permanent CRM
deletes and completed password resets. Each entry keeps the actor (or
`system` for jobs), action, entity, summary, details (`meta`) and IP.
Super admins (`audit.view`) read it at `GET /api/audit-logs` and export it
with `GET /api/exports/audit-logs?format=xlsx|pdf`.

## Tests

```bash
npm test                   # unit and route tests, no database needed
npm run test:integration   # integration tests against TEST_DATABASE_URL
npm run test:all           # both
```

The integration suite needs `TEST_DATABASE_URL` in `.env`, pointing at a
separate database whose name contains `test`, for example on the same
server: `docker exec besttech-pg createdb -U <user> <database>_test`.
**That database is reset from the migrations at the start of every run**,
so never point it at real data.

## Jobs

Invoices past their due date are marked overdue by a nightly job at 01:00
server time, started with the server (`src/jobs/scheduler.ts`; not under
`NODE_ENV=test`). To run it once by hand:

```bash
npm run job:overdue
```

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Run the API with hot reload (tsx) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the compiled API (`dist/server.js`) |
| `npm test` | Unit and route tests |
| `npm run test:integration` | Integration tests (resets `TEST_DATABASE_URL`) |
| `npm run test:all` | Both test suites |
| `npm run prisma:generate` | Regenerate the Prisma client |
| `npm run prisma:migrate` | Create and apply a migration in development |
| `npm run prisma:migrate:deploy` | Apply pending migrations |
| `npm run prisma:seed` | Seed roles, permissions, users and demo data |
| `npm run prisma:studio` | Open Prisma Studio |
| `npm run job:overdue` | Mark overdue invoices once |
