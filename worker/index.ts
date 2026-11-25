import { writeFile } from "node:fs/promises";
import { db } from "../src/server/db";
import { runArchive } from "../src/server/services/exports";
import {
  processPhoto,
  regenerateProjectWatermarks,
} from "../src/server/image-processing/process";
import { queues, startBoss } from "../src/server/jobs/queue";
import { sweepExpiredRecords } from "../src/server/jobs/sweep";
import { abortMultipart, removeObjects } from "../src/server/storage/objects";
import { numberEnv } from "../src/server/storage/s3";
import { z } from "zod";

async function main() {
  const boss = await startBoss(true);
  await boss.work<
    { id: string; regenerateWatermark?: boolean },
    void,
    {
      includeMetadata: true;
      localConcurrency: number;
      pollingIntervalSeconds: number;
    }
  >(
    queues.image,
    {
      includeMetadata: true,
      localConcurrency: numberEnv("IMAGE_WORKER_CONCURRENCY", 2, 8),
      pollingIntervalSeconds: 1,
    },
    async ([job]) =>
      processPhoto(
        job.data.id,
        job.retryCount >= job.retryLimit,
        job.data.regenerateWatermark,
      ),
  );
  await boss.work<{ id: string }>(
    queues.cleanup,
    { pollingIntervalSeconds: 1 },
    async ([job]) => {
      const item = await db.storageCleanup.findUnique({
        where: { id: job.data.id },
      });
      if (!item) return;
      const uploads = z
        .array(z.object({ key: z.string(), uploadId: z.string() }))
        .parse(item.multipart);
      for (const upload of uploads)
        await abortMultipart(upload.key, upload.uploadId);
      await removeObjects(item.keys);
      await db.storageCleanup.deleteMany({ where: { id: item.id } });
    },
  );
  await boss.work<
    { id: string },
    void,
    { includeMetadata: true; pollingIntervalSeconds: number }
  >(
    queues.export,
    { includeMetadata: true, pollingIntervalSeconds: 1 },
    async ([job]) => runArchive(job.data.id, job.retryCount >= job.retryLimit),
  );
  await boss.work<{ id: string }>(
    queues.watermark,
    { pollingIntervalSeconds: 3 },
    async ([job]) => regenerateProjectWatermarks(job.data.id),
  );
  await boss.work(queues.sweep, async () => sweepExpiredRecords());
  await boss.schedule(queues.sweep, "*/10 * * * *");
  process.stdout.write("图片、清理和导出 Worker 已启动。\n");
  async function heartbeat() {
    try {
      await db.$queryRaw`SELECT 1`;
      await writeFile("/tmp/photo-proofing-worker-health", String(Date.now()));
    } catch {
      console.error("Worker heartbeat failed");
    }
  }
  await heartbeat();
  const heartbeatTimer = setInterval(() => void heartbeat(), 10_000);
  const stop = async () => {
    clearInterval(heartbeatTimer);
    await boss.stop({ graceful: true, timeout: 25_000 });
    await db.$disconnect();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
main().catch((error) => {
  console.error(error);
  process.exit(1);
});
