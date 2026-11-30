-- Staff inbox: conversations between staff of one branch. A message is written by exactly one of a
-- staff user (senderId) or a developer replying from GitHub (externalAuthor).
-- CreateTable
CREATE TABLE "inbox_threads" (
    "id" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "subject" TEXT,
    "createdById" TEXT NOT NULL,
    "githubIssueNumber" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inbox_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbox_participants" (
    "threadId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3),
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inbox_participants_pkey" PRIMARY KEY ("threadId","userId")
);

-- CreateTable
CREATE TABLE "inbox_messages" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "senderId" TEXT,
    "externalAuthor" TEXT,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inbox_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "inbox_threads_githubIssueNumber_key" ON "inbox_threads"("githubIssueNumber");

-- CreateIndex
CREATE INDEX "inbox_threads_branchId_lastMessageAt_idx" ON "inbox_threads"("branchId", "lastMessageAt");

-- CreateIndex
CREATE INDEX "inbox_participants_userId_idx" ON "inbox_participants"("userId");

-- CreateIndex
CREATE INDEX "inbox_messages_threadId_createdAt_idx" ON "inbox_messages"("threadId", "createdAt");

-- AddForeignKey
ALTER TABLE "inbox_threads" ADD CONSTRAINT "inbox_threads_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbox_threads" ADD CONSTRAINT "inbox_threads_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbox_participants" ADD CONSTRAINT "inbox_participants_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "inbox_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbox_participants" ADD CONSTRAINT "inbox_participants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "inbox_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- AddCheck
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_author_check" CHECK ((("senderId" IS NOT NULL)::int + ("externalAuthor" IS NOT NULL)::int) = 1);
