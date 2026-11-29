-- Staff only work on shipments assigned to them; creating shipments is
-- for admins. Older databases were seeded with shipments.create on the
-- staff role; take it away.
DELETE FROM "role_permission"
WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "name" = 'staff')
  AND "permission_id" IN (SELECT "id" FROM "permissions" WHERE "name" = 'shipments.create');
