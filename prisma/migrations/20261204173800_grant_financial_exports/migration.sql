-- Exporting financial data (revenue, orders, invoices, stock value) now
-- needs exports.financial. Admins had it implicitly through the invoice
-- CSV export; give it to them on existing databases. Super admins have
-- every permission in code; staff and clients don't get it.
INSERT INTO "permissions" ("name", "description", "updated_at")
VALUES ('exports.financial', 'Export financial data (revenue, orders, invoices, stock value)', CURRENT_TIMESTAMP)
ON CONFLICT ("name") DO NOTHING;

INSERT INTO "role_permission" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r, "permissions" p
WHERE r."name" = 'admin' AND p."name" = 'exports.financial'
ON CONFLICT DO NOTHING;
