-- CreateTable
CREATE TABLE "deploy_announcements" (
    "sha" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deploy_announcements_pkey" PRIMARY KEY ("sha")
);

