import Link from "next/link";
import {
  ArrowRight,
  Camera,
  CircleCheck,
  Clock4,
  FolderOpen,
  ListChecks,
  Plus,
  WandSparkles,
} from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { db } from "@/server/db";
import { admin } from "@/server/http";
import { defaultTimeZone, formatDate } from "@/lib/dates";
import { statusLabel } from "@/schemas/project";

export default async function Dashboard() {
  const { id: ownerId } = await admin();
  const [statuses, tasks, recent, submissions, originals, variants, workspace] =
    await Promise.all([
      db.project.groupBy({ by: ["status"], where: { ownerId }, _count: true }),
      db.retouchTask.count({
        where: { project: { ownerId }, status: { not: "DONE" } },
      }),
      db.project.findMany({
        where: { ownerId },
        orderBy: { updatedAt: "desc" },
        take: 6,
        include: {
          _count: {
            select: { photos: { where: { processingStatus: "READY" } } },
          },
        },
      }),
      db.selectionSubmission.findMany({
        where: { project: { ownerId } },
        orderBy: { submittedAt: "desc" },
        take: 6,
        include: {
          project: { select: { name: true } },
          selectionSession: { select: { clientName: true } },
        },
      }),
      db.photo.aggregate({
        where: { project: { ownerId }, processingStatus: { not: "UPLOADING" } },
        _sum: { fileSize: true },
      }),
      db.photoVariant.aggregate({
        where: { photo: { project: { ownerId } } },
        _sum: { fileSize: true },
      }),
      db.workspaceSettings.findUnique({
        where: { ownerId },
        select: { timezone: true },
      }),
    ]);
  const counts = Object.fromEntries(
    statuses.map((item) => [item.status, item._count]),
  );
  const cards = [
    [
      "项目总数",
      statuses.reduce((sum, entry) => sum + entry._count, 0),
      FolderOpen,
    ],
    ["等待选片", counts.WAITING || 0, Clock4],
    ["选片进行中", counts.SELECTING || 0, ListChecks],
    [
      "选片已提交",
      (counts.SUBMITTED || 0) +
        (counts.RETOUCHING || 0) +
        (counts.COMPLETED || 0),
      CircleCheck,
    ],
    ["待精修照片", tasks, WandSparkles],
    ["已完成项目", counts.COMPLETED || 0, Camera],
  ] as const;
  const bytes = (originals._sum.fileSize || 0) + (variants._sum.fileSize || 0);
  return (
    <>
      <div className="page-title">
        <div>
          <h1>工作台</h1>
          <p>查看项目进度、客户提交与存储用量。</p>
        </div>
        <Link className={buttonVariants()} href="/projects?create=1">
          <Plus /> 新建项目
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        {cards.map(([label, count, Icon]) => (
          <div className="surface min-w-0 p-4" key={label}>
            <div className="muted flex justify-between gap-2 text-xs">
              <span>{label}</span>
              <Icon size={17} />
            </div>
            <strong className="mt-3 block text-2xl font-semibold tabular-nums">
              {count}
            </strong>
          </div>
        ))}
      </div>
      <div className="mt-6 grid items-start gap-4 lg:grid-cols-[1.6fr_1fr]">
        <section className="surface">
          <div className="flex items-center justify-between border-b p-4">
            <h2 className="font-semibold">最近项目</h2>
            <Link className="flex items-center gap-1 text-xs" href="/projects">
              查看全部 <ArrowRight size={14} />
            </Link>
          </div>
          {recent.length ? (
            <ul>
              {recent.map((p) => (
                <li key={p.id} className="border-b last:border-0">
                  <Link
                    href={`/projects/${p.id}`}
                    className="flex items-center gap-3 px-4 py-3 hover:bg-muted"
                  >
                    <FolderOpen size={18} className="muted" />
                    <div className="min-w-0 flex-1">
                      <strong className="block truncate text-sm">
                        {p.name}
                      </strong>
                      <small className="muted">
                        {p.clientName} · {p._count.photos} 张
                      </small>
                    </div>
                    <Badge variant="outline">{statusLabel[p.status]}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty">
              <FolderOpen size={28} />
              <strong>还没有项目</strong>
              <p>创建项目后即可上传照片并分享给客户。</p>
            </div>
          )}
        </section>
        <div className="grid gap-4">
          <section className="surface">
            <h2 className="border-b p-4 font-semibold">最近客户提交</h2>
            {submissions.length ? (
              <ul>
                {submissions.map((s) => (
                  <li key={s.id} className="border-b px-4 py-3 last:border-0">
                    <Link
                      href={`/projects/${s.projectId}?tab=results`}
                      className="block text-sm font-medium hover:underline"
                    >
                      {s.project.name}
                    </Link>
                    <small className="muted">
                      {s.selectionSession.clientName} ·{" "}
                      {formatDate(
                        s.submittedAt,
                        workspace?.timezone || defaultTimeZone,
                        true,
                      )}
                    </small>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="empty">
                <ListChecks size={25} />
                <strong>暂无提交</strong>
              </div>
            )}
          </section>
          <section className="surface p-4">
            <Link
              href="/storage"
              className="flex justify-between font-semibold"
            >
              存储使用情况 <ArrowRight size={18} />
            </Link>
            <p className="muted mt-3 text-sm">
              {(bytes / 1024 / 1024).toFixed(2)} MB · 原始文件及衍生图
            </p>
          </section>
        </div>
      </div>
    </>
  );
}
