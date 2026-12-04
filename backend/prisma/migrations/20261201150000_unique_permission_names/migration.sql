BEGIN;

LOCK TABLE "permissions" IN SHARE ROW EXCLUSIVE MODE;

WITH ranked_permissions AS (
  SELECT "id", ROW_NUMBER() OVER (
    PARTITION BY "name" ORDER BY "createdAt", "id"
  ) AS position
  FROM "permissions"
)
DELETE FROM "permissions"
USING ranked_permissions
WHERE "permissions"."id" = ranked_permissions."id"
  AND ranked_permissions.position > 1;

CREATE UNIQUE INDEX "permissions_name_key" ON "permissions"("name");

COMMIT;
