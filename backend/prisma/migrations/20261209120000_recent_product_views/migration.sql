-- CreateTable
CREATE TABLE "recent_product_views" (
    "userId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "viewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recent_product_views_pkey" PRIMARY KEY ("userId","branchId","productId")
);

-- CreateIndex
CREATE INDEX "recent_product_views_userId_branchId_viewedAt_idx" ON "recent_product_views"("userId", "branchId", "viewedAt");
