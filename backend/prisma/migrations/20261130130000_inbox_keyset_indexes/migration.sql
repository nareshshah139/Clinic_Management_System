-- DropIndex
DROP INDEX "inbox_messages_threadId_createdAt_idx";

-- CreateIndex
CREATE INDEX "inbox_messages_threadId_createdAt_id_idx" ON "inbox_messages"("threadId", "createdAt", "id");
