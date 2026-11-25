import Link from "next/link";
import { db } from "@/server/db";
import { admin } from "@/server/http";
import { bucket } from "@/server/storage/s3";
import { defaultTimeZone, formatDate } from "@/lib/dates";
import { storageLabels } from "@/schemas/storage";
import { buttonVariants } from "@/components/ui/button";

const bytes = (number: number) =>
  number >= 1024 ** 3
    ? (number / 1024 ** 3).toFixed(2) + " GB"
    : (number / 1024 ** 2).toFixed(2) + " MB";
export default async function Storage() {
  const { id: ownerId } = await admin();
  const [originals, variants, projects, exports, workspace, activeStorage] =
    await Promise.all([
      db.photo.aggregate({
        where: { project: { ownerId }, processingStatus: { not: "UPLOADING" } },
        _count: true,
        _sum: { fileSize: true },
      }),
      db.photoVariant.aggregate({
        where: { photo: { project: { ownerId } } },
        _count: true,
        _sum: { fileSize: true },
      }),
      db.$queryRaw<
        { id: string; name: string; originals: bigint; variants: bigint }[]
      >`
      SELECT p.id, p.name,
        COALESCE((SELECT SUM(i."fileSize") FROM "Photo" i WHERE i."projectId" = p.id AND i."processingStatus" <> 'UPLOADING'), 0) AS originals,
        COALESCE((SELECT SUM(v."fileSize") FROM "PhotoVariant" v JOIN "Photo" i ON i.id = v."photoId" WHERE i."projectId" = p.id), 0) AS variants
      FROM "Project" p WHERE p."ownerId" = ${ownerId} ORDER BY 3 DESC, 4 DESC, p.name LIMIT 50`,
      db.exportJob.findMany({
        where: {
          project: { ownerId },
          status: "READY",
          expiresAt: { gt: new Date() },
        },
        orderBy: { expiresAt: "asc" },
        take: 20,
        select: {
          id: true,
          expiresAt: true,
          project: { select: { name: true } },
        },
      }),
      db.workspaceSettings.findUnique({
        where: { ownerId },
        select: { timezone: true },
      }),
      db.storageConfig.findFirst({
        where: { ownerId, active: true },
        select: { provider: true, bucket: true },
      }),
    ]);
  return (
    <>
      <div className="page-title">
        <div>
          <h1>存储管理</h1>
          <p>
            新文件写入{" "}
            {activeStorage
              ? `${storageLabels[activeStorage.provider]} · ${activeStorage.bucket}`
              : `服务器默认存储 · ${bucket}`}
          </p>
        </div>
        <Link
          href="/settings?section=storage"
          className={buttonVariants({ variant: "outline" })}
        >
          对象存储设置
        </Link>
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {[
          [
            "照片用量",
            bytes(
              (originals._sum.fileSize || 0) + (variants._sum.fileSize || 0),
            ),
          ],
          [
            "原始上传",
            `${bytes(originals._sum.fileSize || 0)} · ${originals._count} 个`,
          ],
          [
            "衍生图片",
            `${bytes(variants._sum.fileSize || 0)} · ${variants._count} 个`,
          ],
        ].map(([label, value]) => (
          <div key={label} className="surface p-4">
            <p className="muted text-sm">{label}</p>
            <strong className="mt-2 block text-lg">{value}</strong>
          </div>
        ))}
      </div>
      <section className="surface mb-4 divide-y">
        <h2 className="p-4 font-semibold">按项目查看</h2>
        {projects.length ? (
          projects.map((p) => (
            <div
              key={p.id}
              className="flex flex-wrap justify-between gap-2 p-4 text-sm"
            >
              <Link className="hover:underline" href={`/projects/${p.id}`}>
                {p.name}
              </Link>
              <span className="muted">
                原图 {bytes(Number(p.originals))} · 衍生{" "}
                {bytes(Number(p.variants))}
              </span>
            </div>
          ))
        ) : (
          <p className="empty">暂无项目用量</p>
        )}
      </section>
      <section className="surface divide-y">
        <h2 className="p-4 font-semibold">可下载导出</h2>
        {exports.length ? (
          exports.map((job) => (
            <div
              key={job.id}
              className="flex flex-wrap justify-between gap-2 p-4 text-sm"
            >
              <a
                className="hover:underline"
                href={`/api/jobs/${job.id}?download=1`}
              >
                {job.project.name} ZIP
              </a>
              <span className="muted">
                有效至{" "}
                {formatDate(
                  job.expiresAt,
                  workspace?.timezone || defaultTimeZone,
                  true,
                )}
              </span>
            </div>
          ))
        ) : (
          <p className="empty">暂无可下载导出</p>
        )}
      </section>
    </>
  );
}
