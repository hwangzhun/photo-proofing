CREATE TYPE "StorageProvider" AS ENUM ('ALIYUN', 'QINIU', 'TENCENT');

CREATE TABLE "StorageConfig" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "provider" "StorageProvider" NOT NULL,
    "region" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "endpoint" TEXT,
    "credentials" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "StorageConfig_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StorageConfig_ownerId_provider_region_bucket_key" ON "StorageConfig"("ownerId", "provider", "region", "bucket");
CREATE INDEX "StorageConfig_ownerId_active_idx" ON "StorageConfig"("ownerId", "active");
CREATE UNIQUE INDEX "StorageConfig_one_active_per_owner" ON "StorageConfig"("ownerId") WHERE "active";
ALTER TABLE "StorageConfig" ADD CONSTRAINT "StorageConfig_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
