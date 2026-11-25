ALTER TABLE "StorageCleanup" ADD COLUMN "multipart" JSONB NOT NULL DEFAULT '[]';
CREATE INDEX "Photo_processingStatus_updatedAt_idx" ON "Photo"("processingStatus", "updatedAt");
