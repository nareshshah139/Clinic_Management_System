BEGIN;

LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE;

UPDATE "users"
SET "resetToken" = NULL, "resetTokenExpiry" = NULL
WHERE "resetToken" IN (
    SELECT "resetToken"
    FROM "users"
    WHERE "resetToken" IS NOT NULL
    GROUP BY "resetToken"
    HAVING COUNT(*) > 1
);

CREATE UNIQUE INDEX "users_resetToken_key" ON "users"("resetToken");

COMMIT;
