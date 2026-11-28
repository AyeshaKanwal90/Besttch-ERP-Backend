-- Deleting invoices is now super-admin only. Older databases were seeded
-- with invoices.delete on the admin role; take it away.
DELETE FROM "role_permission"
WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "name" = 'admin')
  AND "permission_id" IN (SELECT "id" FROM "permissions" WHERE "name" = 'invoices.delete');
