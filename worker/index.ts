import { db } from "../src/server/db";
import { processPhoto } from "../src/server/image-processing/process";
import { queues, startBoss } from "../src/server/jobs/queue";
import { numberEnv, removeObjects } from "../src/server/storage/s3";

async function main() {
  const boss = await startBoss(true);
  await boss.work<{ id: string }, void, { includeMetadata: true; localConcurrency: number; pollingIntervalSeconds: number }>(queues.image, {
    includeMetadata: true, localConcurrency: numberEnv("IMAGE_WORKER_CONCURRENCY", 2, 8), pollingIntervalSeconds: 1,
  }, async ([job]) => processPhoto(job.data.id, job.retryCount >= job.retryLimit));
  await boss.work<{ id: string }>(queues.cleanup, { pollingIntervalSeconds: 1 }, async ([job]) => {
    const item = await db.storageCleanup.findUnique({ where: { id: job.data.id } });
    if (!item) return;
    await removeObjects(item.keys);
    await db.storageCleanup.deleteMany({ where: { id: item.id } });
  });
  process.stdout.write("图片与清理 Worker 已启动。\n");
  const stop = async () => { await boss.stop({ graceful: true, timeout: 25_000 }); await db.$disconnect(); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
main().catch(error => { console.error(error); process.exit(1); });
