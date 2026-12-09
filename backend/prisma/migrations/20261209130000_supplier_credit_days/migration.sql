-- AlterTable
ALTER TABLE "suppliers" ADD COLUMN "creditDays" INTEGER NOT NULL DEFAULT 30;

UPDATE "suppliers"
SET "creditDays" = LEAST(substring(lower("paymentTerms") from '(\d{1,3})\s*days?')::INTEGER, 365)
WHERE "paymentTerms" ~* '\d{1,3}\s*days?';
