import { Readable, PassThrough } from "node:stream";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { ZipArchive } from "archiver";
import ExcelJS from "exceljs";
import { stringify } from "csv-stringify/sync";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { z } from "zod";
import type { ExportType } from "@prisma/client";
import { db } from "@/server/db";
import { HttpError, must } from "@/server/http";
import { enqueue, queues } from "@/server/jobs/queue";
import { selectionLabels } from "@/schemas/project";
import { snapshotRow, type SnapshotRow } from "@/schemas/selection";
import { newStorageKey, objectTarget } from "@/server/storage/targets";
import { lockProject, ownedProject, planCleanup } from "./projects";

const schema = z.object({
  clientName: z.string(),
  projectName: z.string(),
  selectionLimit: z.number(),
  extraSelectionPrice: z.number(),
  rows: z.array(snapshotRow),
});
export const downloadFormat = z.enum(["txt", "comma", "stem", "csv", "xlsx"]);
export const archiveFormat = z.enum([
  "ORIGINALS",
  "PREVIEWS",
  "SHEET",
  "PACKAGE",
]);
type Submission = Awaited<ReturnType<typeof selectedSubmission>>;
const taskLabels = { PENDING: "待精修", IN_PROGRESS: "精修中", DONE: "已精修" };

export async function selectedSubmission(projectId: string, id?: string) {
  const submission = must(
    await db.selectionSubmission.findFirst({
      where: { projectId, id },
      orderBy: [{ submittedAt: "desc" }, { id: "asc" }],
      include: { tasks: { select: { photoId: true, status: true } } },
    }),
    "暂无选片提交记录",
  );
  return { ...submission, snapshot: schema.parse(submission.snapshot) };
}

function listRows(submission: Submission) {
  const states = new Map(
    submission.tasks.map((task) => [task.photoId, taskLabels[task.status]]),
  );
  return submission.snapshot.rows.map((item, index) => [
    index + 1,
    item.filename,
    item.group || "",
    submission.snapshot.clientName,
    selectionLabels[item.status],
    item.isFavorite ? "是" : "否",
    item.note,
    submission.submittedAt.toISOString(),
    states.get(item.photoId) || "",
  ]);
}
const columns = [
  "序号",
  "原始文件名",
  "照片分组",
  "客户名称",
  "选片状态",
  "收藏状态",
  "修图文字备注",
  "提交时间",
  "修图状态",
];
function protectCell(value: string | number) {
  return typeof value === "string" && /^[\s\u200B-\u200D]*[=+\-@]/.test(value)
    ? "'" + value
    : value;
}
export async function workbookBytes(submission: Submission) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("选片结果", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  sheet.columns = columns.map((header, index) => ({
    header,
    width: [8, 36, 20, 22, 15, 12, 55, 27, 15][index],
  }));
  sheet.getRow(1).font = { bold: true };
  sheet.addRows(listRows(submission));
  sheet.autoFilter = "A1:I1";
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
const filenames = (rows: SnapshotRow[], stem = false) =>
  rows
    .filter((row) => row.status === "SELECTED")
    .map((row) => (stem ? row.stem : row.filename));

export async function createDownload(
  submission: Submission,
  format: z.output<typeof downloadFormat>,
) {
  const { projectName, rows } = submission.snapshot;
  if (format === "xlsx")
    return {
      filename: projectName + ".xlsx",
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      data: await workbookBytes(submission),
    };
  if (format === "csv")
    return {
      filename: projectName + ".csv",
      mime: "text/csv; charset=utf-8",
      data: stringify(
        [columns, ...listRows(submission).map((row) => row.map(protectCell))],
        { bom: true },
      ),
    };
  const files = filenames(rows, format === "stem");
  const data =
    format === "comma"
      ? stringify([files], { eof: false })
      : files.join("\n") + (files.length ? "\n" : "");
  return {
    filename: projectName + ".txt",
    mime: "text/plain; charset=utf-8",
    data,
  };
}

export function attachment(filename: string) {
  return (
    "attachment; filename*=UTF-8''" +
    encodeURIComponent(filename).replace(
      /['()*]/g,
      (character) => "%" + character.charCodeAt(0).toString(16),
    )
  );
}
function safeName(name: string) {
  return (
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .replace(/^[. ]+|[. ]+$/g, "")
      .slice(0, 180) || "照片"
  );
}
function uniqueEntry(name: string, used: Set<string>) {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let unique = name;
  for (let index = 2; used.has(unique.toLowerCase()); index++)
    unique = `${stem} (${index})${ext}`;
  used.add(unique.toLowerCase());
  return unique;
}

export async function requestArchive(
  ownerId: string,
  projectId: string,
  submissionId: string,
  type: ExportType,
) {
  await ownedProject(ownerId, projectId);
  await selectedSubmission(projectId, submissionId);
  return db.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    const id = randomUUID();
    const job = await tx.exportJob.create({
      data: {
        id,
        projectId,
        submissionId,
        type,
        storageKey: await newStorageKey(
          tx,
          ownerId,
          `photo-proofing/${projectId}/exports/${id}.zip`,
        ),
        expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
      },
    });
    await enqueue(tx, queues.export, job.id);
    return job;
  });
}
export async function runArchive(id: string, finalAttempt: boolean) {
  const job = await db.exportJob.findUnique({ where: { id } });
  if (!job || job.status !== "QUEUED") return;
  const storageKey =
    job.storageKey || `projects/${job.projectId}/exports/${id}.zip`;
  const destination = await objectTarget(storageKey);
  const archive = new ZipArchive({ store: true });
  const stream = new PassThrough();
  const writer = new Upload({
    client: destination.client,
    params: {
      Bucket: destination.bucket,
      Key: destination.key,
      Body: stream,
      ContentType: "application/zip",
      ContentDisposition: attachment("选片导出.zip"),
    },
    queueSize: 2,
    partSize: 5 * 1024 ** 2,
  });
  archive.on("error", (error) => stream.destroy(error));
  archive.pipe(stream);
  const upload = writer.done();
  void upload.catch((error) =>
    archive.destroy(error instanceof Error ? error : new Error("导出上传失败")),
  );
  const root = (submission: Submission) =>
    safeName(submission.snapshot.projectName) + "/";
  try {
    const submission = await selectedSubmission(
      job.projectId,
      job.submissionId,
    );
    const folder = root(submission);
    const selected = submission.snapshot.rows.filter(
      (photo) => photo.status === "SELECTED",
    );
    if (job.type === "PACKAGE" || job.type === "SHEET") {
      archive.append(await workbookBytes(submission), {
        name: folder + "retouch-notes.xlsx",
      });
    }
    if (job.type === "PACKAGE") {
      archive.append(filenames(selected).join("\n") + "\n", {
        name: folder + "selected-files.txt",
      });
      archive.append(
        JSON.stringify(
          { ...submission.snapshot, submittedAt: submission.submittedAt },
          null,
          2,
        ),
        { name: folder + "selection-data.json" },
      );
    }
    if (job.type !== "SHEET") {
      const photos = await db.photo.findMany({
        where: {
          projectId: job.projectId,
          id: { in: selected.map((photo) => photo.photoId) },
        },
        include: {
          variants: {
            where: { type: "PREVIEW" },
            select: { storageKey: true },
          },
        },
      });
      const entries = new Map(photos.map((photo) => [photo.id, photo]));
      const used = new Set<string>();
      const missing: string[] = [];
      for (const row of selected) {
        const photo = entries.get(row.photoId);
        const key =
          job.type === "PREVIEWS"
            ? photo?.variants[0]?.storageKey
            : photo?.storageKey;
        if (!key) {
          missing.push(row.filename);
          continue;
        }
        const source = await objectTarget(key);
        const result = await source.client.send(
          new GetObjectCommand({ Bucket: source.bucket, Key: source.key }),
        );
        if (!(result.Body instanceof Readable))
          throw new Error("无法读取归档文件");
        const filename = uniqueEntry(
          safeName(job.type === "PREVIEWS" ? row.stem + ".webp" : row.filename),
          used,
        );
        const path = folder + "selected-photos/" + filename;
        const entry = once(archive, "entry").then(async ([detail]) => {
          while (detail.name !== path) [detail] = await once(archive, "entry");
        });
        result.Body.on("error", (error) => archive.destroy(error));
        archive.append(result.Body, { name: path });
        await Promise.race([entry, upload]);
      }
      if (missing.length)
        archive.append(missing.join("\n") + "\n", {
          name: folder + "missing-files.txt",
        });
    }
    await Promise.all([archive.finalize(), upload]);
    await db.$transaction(async (tx) => {
      await lockProject(tx, job.projectId);
      const updated = await tx.exportJob.updateMany({
        where: { id, status: "QUEUED", expiresAt: { gt: new Date() } },
        data: { status: "READY", storageKey },
      });
      if (!updated.count) await planCleanup(tx, job.projectId, [storageKey]);
    });
  } catch (error) {
    archive.abort();
    stream.destroy();
    await writer.abort().catch(() => {});
    if (finalAttempt)
      await db.exportJob.updateMany({
        where: { id, status: "QUEUED" },
        data: { status: "FAILED", error: "无法生成压缩包，请重新发起导出。" },
      });
    throw error;
  }
}

export async function authorizedJob(ownerId: string, id: string) {
  const job = must(
    await db.exportJob.findFirst({ where: { id, project: { ownerId } } }),
    "任务不存在",
  );
  if (job.expiresAt <= new Date()) throw new HttpError(410, "导出已过期");
  return job;
}
