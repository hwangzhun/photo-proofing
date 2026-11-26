import Link from "next/link";
import { adminRead } from "@/server/go-backend";
import { defaultTimeZone, formatDate } from "@/lib/dates";
import { storageLabels } from "@/schemas/storage";
import { buttonVariants } from "@/components/ui/button";

const bytes = (number: number) =>
  number >= 1024 ** 3
    ? (number / 1024 ** 3).toFixed(2) + " GB"
    : (number / 1024 ** 2).toFixed(2) + " MB";
export default async function Storage() {
  const {
    originalBytes,
    originalCount,
    variantBytes,
    variantCount,
    projects,
    exports,
    timezone,
    activeStorage,
    defaultBucket,
  } = await adminRead<{
    originalBytes: number;
    originalCount: number;
    variantBytes: number;
    variantCount: number;
    projects: {
      id: string;
      name: string;
      originals: number;
      variants: number;
    }[];
    exports: { id: string; name: string; expiresAt: string }[];
    timezone: string | null;
    activeStorage: {
      provider: keyof typeof storageLabels;
      bucket: string;
    } | null;
    defaultBucket: string;
  }>("/api/storage");
  return (
    <>
      <div className="page-title">
        <div>
          <h1>存储管理</h1>
          <p>
            新文件写入{" "}
            {activeStorage
              ? `${storageLabels[activeStorage.provider]} · ${activeStorage.bucket}`
              : `服务器默认存储 · ${defaultBucket}`}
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
          ["照片用量", bytes(originalBytes + variantBytes)],
          ["原始上传", `${bytes(originalBytes)} · ${originalCount} 个`],
          ["衍生图片", `${bytes(variantBytes)} · ${variantCount} 个`],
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
                原图 {bytes(p.originals)} · 衍生 {bytes(p.variants)}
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
                {job.name} ZIP
              </a>
              <span className="muted">
                有效至{" "}
                {formatDate(job.expiresAt, timezone || defaultTimeZone, true)}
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
