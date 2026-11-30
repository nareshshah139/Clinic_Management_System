-- AlterTable
ALTER TABLE "inbox_messages" ADD COLUMN     "externalId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "inbox_messages_externalId_key" ON "inbox_messages"("externalId");

