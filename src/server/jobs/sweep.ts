import { db } from "@/server/db";
import { lockProject, planCleanup } from "@/server/services/projects";

export async function sweepExpiredRecords() {
  const now = new Date();
  const stale = new Date(now.getTime() - 24 * 60 * 60_000);
  const [exports, uploads] = await Promise.all([
    db.exportJob.findMany({
      where: { expiresAt: { lte: now } },
      orderBy: { expiresAt: "asc" },
      take: 200,
      select: { id: true, projectId: true, storageKey: true },
    }),
    db.photo.findMany({
      where: { processingStatus: "UPLOADING", updatedAt: { lt: stale } },
      orderBy: { updatedAt: "asc" },
      take: 200,
      select: { id: true, projectId: true, storageKey: true, uploadId: true },
    }),
    db.galleryRateLimit.deleteMany({ where: { expiresAt: { lte: now } } }),
  ]);
  for (const item of exports)
    await db.$transaction(async (tx) => {
      await lockProject(tx, item.projectId);
      const deleted = await tx.exportJob.deleteMany({
        where: { id: item.id, expiresAt: { lte: now } },
      });
      if (deleted.count)
        await planCleanup(tx, item.projectId, [
          item.storageKey ||
            `projects/${item.projectId}/exports/${item.id}.zip`,
        ]);
    });
  for (const item of uploads)
    await db.$transaction(async (tx) => {
      await lockProject(tx, item.projectId);
      const deleted = await tx.photo.deleteMany({
        where: {
          id: item.id,
          processingStatus: "UPLOADING",
          updatedAt: { lt: stale },
        },
      });
      if (deleted.count) {
        const multipart = item.uploadId
          ? [{ key: item.storageKey, uploadId: item.uploadId }]
          : [];
        await planCleanup(tx, item.projectId, [item.storageKey], multipart);
      }
    });
}
