-- Clients have no CRM access. Older databases were seeded with
-- crm.contacts.view.own on the client role; take it away.
DELETE FROM "role_permission"
WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "name" = 'client')
  AND "permission_id" IN (SELECT "id" FROM "permissions" WHERE "name" = 'crm.contacts.view.own');
