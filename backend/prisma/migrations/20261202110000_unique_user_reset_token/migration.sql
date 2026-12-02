BEGIN;

LOCK TABLE "User" IN SHARE ROW EXCLUSIVE MODE;

UPDATE "User"
SET "resetToken" = NULL, "resetTokenExpiry" = NULL
WHERE "resetToken" IN (
    SELECT "resetToken"
    FROM "User"
    WHERE "resetToken" IS NOT NULL
    GROUP BY "resetToken"
    HAVING COUNT(*) > 1
);

CREATE UNIQUE INDEX "User_resetToken_key" ON "User"("resetToken");

COMMIT;
