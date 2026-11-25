import { Prisma, type ProjectStatus } from "@prisma/client";
import { z } from "zod";
import { projectSettings } from "@/schemas/project";
import { snapshotRow, type SelectionPatch } from "@/schemas/selection";
import { db } from "@/server/db";
import { HttpError } from "@/server/http";
import { lockProject } from "./projects";
import { createSubmissionTasks } from "./retouch";
import {
  findShare,
  liveShare,
  requireClient,
  type ActiveShare,
} from "./shares";

export const gallerySettings = (link: ActiveShare) =>
  projectSettings.parse(link.project.settings);
export const isLocked = (link: ActiveShare) =>
  link.selection.status === "SUBMITTED" ||
  (!!link.project.selectionDeadline &&
    link.project.selectionDeadline <= new Date());
type Counts = {
  all: number;
  recommended: number;
  favorite: number;
  selected: number;
  maybe: number;
  rejected: number;
  notes: number;
};

export async function summary(
  link: ActiveShare,
  tx: Prisma.TransactionClient = db,
) {
  const [counts] = await tx.$queryRaw<Counts[]>`
    SELECT count(*)::int AS "all", (count(*) FILTER (WHERE p."isRecommended"))::int AS recommended,
      (count(*) FILTER (WHERE s."isFavorite"))::int AS favorite,
      (count(*) FILTER (WHERE s.status = 'SELECTED'))::int AS selected,
      (count(*) FILTER (WHERE s.status = 'MAYBE'))::int AS maybe,
      (count(*) FILTER (WHERE s.status = 'REJECTED'))::int AS rejected,
      (count(*) FILTER (WHERE s.note <> ''))::int AS notes
    FROM "Photo" p LEFT JOIN "PhotoSelection" s ON p.id = s."photoId" AND s."selectionSessionId" = ${link.selection.id}
    WHERE p."projectId" = ${link.projectId} AND p."processingStatus" = 'READY'
      ${gallerySettings(link).watermark ? Prisma.sql`AND EXISTS (SELECT 1 FROM "PhotoVariant" v WHERE v."photoId" = p.id AND v.type = 'WATERMARK_THUMB')` : Prisma.empty}`;
  const extra = Math.max(0, counts.selected - link.project.selectionLimit);
  return {
    revision: link.selection.revision,
    locked: isLocked(link),
    submittedAt: link.selection.submittedAt,
    counts,
    extra,
    fee: extra * link.project.extraSelectionPrice,
  };
}
function revisionMatches(link: ActiveShare, revision: number) {
  if (link.selection.revision !== revision)
    throw new HttpError(
      409,
      "其他设备已更新选片，请同步后重试",
      "REVISION_CHANGED",
    );
}
function editable(link: ActiveShare) {
  if (isLocked(link))
    throw new HttpError(409, "选片已锁定或超过截止时间", "LOCKED");
}
export function checkQuota(
  count: number,
  limit: number,
  extraAllowed: boolean,
  exact: boolean,
  submitting: boolean,
) {
  if (!extraAllowed && count > limit)
    throw new HttpError(422, `最多可以选择 ${limit} 张精修照片`, "LIMIT");
  if (submitting && exact && count < limit)
    throw new HttpError(422, `请先选满 ${limit} 张精修照片`, "LIMIT");
}

export async function applySelections(
  token: string,
  original: ActiveShare,
  cookie: string | undefined,
  revision: number,
  changes: SelectionPatch[],
) {
  return db.$transaction(
    async (tx) => {
      await lockProject(tx, original.projectId);
      const link = await findShare(token, tx);
      requireClient(link, cookie);
      editable(link);
      revisionMatches(link, revision);
      const p = gallerySettings(link);
      const photoIds = changes.map((c) => c.photoId);
      const allowedPhotos = await tx.photo.count({
        where: {
          projectId: link.projectId,
          id: { in: photoIds },
          processingStatus: "READY",
          ...(p.watermark
            ? { variants: { some: { type: "WATERMARK_THUMB" } } }
            : {}),
        },
      });
      if (allowedPhotos !== changes.length)
        throw new HttpError(404, "所选照片不可用");
      const current = await tx.photoSelection.findMany({
        where: {
          selectionSessionId: link.selection.id,
          photoId: { in: photoIds },
        },
      });
      const existing = new Map(current.map((item) => [item.photoId, item]));
      const count = await tx.photoSelection.count({
        where: { selectionSessionId: link.selection.id, status: "SELECTED" },
      });
      let nextCount = count;
      const records = changes.map((change) => {
        if (
          (change.isFavorite === true && !p.favorite) ||
          (change.status === "MAYBE" && !p.maybe) ||
          (change.status === "REJECTED" && !p.reject) ||
          (change.note && !p.note)
        )
          throw new HttpError(403, "项目未启用此选片操作");
        const before = existing.get(change.photoId);
        const status = change.status ?? before?.status ?? "UNDECIDED";
        nextCount +=
          Number(status === "SELECTED") - Number(before?.status === "SELECTED");
        return {
          photoId: change.photoId,
          status,
          isFavorite: change.isFavorite ?? before?.isFavorite ?? false,
          note: change.note ?? before?.note ?? "",
        };
      });
      checkQuota(
        nextCount,
        link.project.selectionLimit,
        link.project.allowExtraSelection,
        link.project.requireExactCount,
        false,
      );
      const sessionId = link.selection.id;
      const empty = records
        .filter(
          (row) => row.status === "UNDECIDED" && !row.isFavorite && !row.note,
        )
        .map((row) => row.photoId);
      if (empty.length)
        await tx.photoSelection.deleteMany({
          where: { selectionSessionId: sessionId, photoId: { in: empty } },
        });
      const active = records.filter((row) => !empty.includes(row.photoId));
      if (active.length)
        await tx.$executeRaw`
      INSERT INTO "PhotoSelection" (id, "selectionSessionId", "photoId", status, "isFavorite", note, "updatedAt")
      VALUES ${Prisma.join(active.map((row) => Prisma.sql`(gen_random_uuid()::text, ${sessionId}, ${row.photoId}, ${row.status}::"SelectionStatus", ${row.isFavorite}, ${row.note}, now())`))}
      ON CONFLICT ("selectionSessionId", "photoId") DO UPDATE SET
      status = EXCLUDED.status, "isFavorite" = EXCLUDED."isFavorite", note = EXCLUDED.note, "updatedAt" = now()`;
      link.selection = await tx.selectionSession.update({
        where: { id: sessionId },
        data: { revision: { increment: 1 } },
      });
      const projectStatus =
        link.project.status === "WAITING" ? "SELECTING" : undefined;
      await tx.project.update({
        where: { id: link.projectId },
        data: { status: projectStatus, updatedAt: new Date() },
      });
      return summary(link, tx);
    },
    { timeout: 15_000 },
  );
}

export async function submitSelections(
  token: string,
  original: ActiveShare,
  cookie: string | undefined,
  revision: number,
) {
  return db.$transaction(
    async (tx) => {
      await lockProject(tx, original.projectId);
      const link = await findShare(token, tx);
      requireClient(link, cookie);
      if (
        link.selection.status === "SUBMITTED" &&
        link.selection.revision === revision + 1
      )
        return summary(link, tx);
      editable(link);
      revisionMatches(link, revision);
      const photos = await tx.photoSelection.findMany({
        where: { selectionSessionId: link.selection.id },
        include: { photo: { include: { group: true } } },
        orderBy: [{ photo: { originalFilename: "asc" } }, { photoId: "asc" }],
      });
      const selectedIds = photos
        .filter((row) => row.status === "SELECTED")
        .map((row) => row.photoId);
      checkQuota(
        selectedIds.length,
        link.project.selectionLimit,
        link.project.allowExtraSelection,
        link.project.requireExactCount,
        true,
      );
      const state = await tx.selectionSubmission.aggregate({
        where: { selectionSessionId: link.selection.id },
        _max: { version: true },
      });
      const now = new Date();
      const submission = await tx.selectionSubmission.create({
        select: { id: true },
        data: {
          projectId: link.projectId,
          selectionSessionId: link.selection.id,
          version: (state._max.version || 0) + 1,
          submittedAt: now,
          snapshot: {
            clientName: link.selection.clientName,
            projectName: link.project.name,
            selectionLimit: link.project.selectionLimit,
            extraSelectionPrice: link.project.extraSelectionPrice,
            rows: z.array(snapshotRow).parse(
              photos.map((row) => ({
                photoId: row.photoId,
                filename: row.photo.originalFilename,
                stem: row.photo.filenameStem,
                group: row.photo.group?.name ?? null,
                status: row.status,
                isFavorite: row.isFavorite,
                note: row.note,
              })),
            ),
          },
        },
      });
      if (selectedIds.length)
        await createSubmissionTasks(
          tx,
          link.projectId,
          submission.id,
          selectedIds,
        );
      link.selection = await tx.selectionSession.update({
        where: { id: link.selection.id },
        data: {
          revision: { increment: 1 },
          status: "SUBMITTED",
          submittedAt: now,
        },
      });
      const remaining = await tx.selectionSession.count({
        where: {
          projectId: link.projectId,
          status: "OPEN",
          shareLink: liveShare(now),
        },
      });
      let status: ProjectStatus | undefined;
      if (["WAITING", "SELECTING"].includes(link.project.status)) {
        const hasPendingTasks =
          !remaining &&
          (selectedIds.length ||
            (await tx.retouchTask.count({
              where: { projectId: link.projectId, status: { not: "DONE" } },
            })));
        status = remaining
          ? "SELECTING"
          : hasPendingTasks
            ? "RETOUCHING"
            : "SUBMITTED";
      } else if (link.project.status === "COMPLETED" && selectedIds.length) {
        status = "RETOUCHING";
      }
      await tx.project.update({
        where: { id: link.projectId },
        data: { status, updatedAt: now },
      });
      await tx.activityLog.create({
        data: {
          projectId: link.projectId,
          action: "SUBMIT_SELECTION",
          resourceType: "selection",
          resourceId: link.selection.id,
        },
      });
      return summary(link, tx);
    },
    { timeout: 20_000 },
  );
}
