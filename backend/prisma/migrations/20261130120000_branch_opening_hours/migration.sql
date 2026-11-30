-- A clinic records its opening hours in Settings, and every bill and receipt prints them at the foot.
ALTER TABLE "branches" ADD COLUMN "openingHours" TEXT;
