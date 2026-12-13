-- CreateTable
CREATE TABLE "PendingImage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "volumeId" TEXT NOT NULL,
    "requestedPage" INTEGER,
    "pageIndex" INTEGER NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "imageChecksum" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "PendingImage_volumeId_fkey" FOREIGN KEY ("volumeId") REFERENCES "MangaVolume" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "PendingImage_status_createdAt_idx" ON "PendingImage"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PendingImage_volumeId_idx" ON "PendingImage"("volumeId");
