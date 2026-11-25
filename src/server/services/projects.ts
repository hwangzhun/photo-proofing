import { Prisma, type ProjectStatus } from "@prisma/client";
import { db } from "@/server/db";
import { HttpError, must } from "@/server/http";
import { enqueue, queues } from "@/server/jobs/queue";
import { signedImage } from "@/server/storage/objects";
import { projectInput } from "@/schemas/project";
import type { z } from "zod";

export const ownedProject = async (ownerId: string, id: string) =>
  must(await db.project.findFirst({ where: { id, ownerId } }), "项目不存在");

export function toProjectData(input: z.output<typeof projectInput>) {
  return {
    ...input,
    shootDate: input.shootDate
      ? new Date(input.shootDate + "T00:00:00Z")
      : null,
    selectionDeadline: input.selectionDeadline
      ? new Date(input.selectionDeadline)
      : null,
  };
}

export async function lockProject(
  tx: Prisma.TransactionClient,
  projectId: string,
) {
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
}

const transitions: Partial<Record<ProjectStatus, ProjectStatus[]>> = {
  DRAFT: ["ARCHIVED"],
  WAITING: ["ARCHIVED"],
  SELECTING: ["ARCHIVED"],
  SUBMITTED: ["RETOUCHING", "ARCHIVED"],
  RETOUCHING: ["COMPLETED", "ARCHIVED"],
  COMPLETED: ["ARCHIVED"],
  ARCHIVED: ["DRAFT"],
};
export async function changeProjectStatus(
  ownerId: string,
  id: string,
  status: ProjectStatus,
) {
  await ownedProject(ownerId, id);
  return db.$transaction(async (tx) => {
    await lockProject(tx, id);
    const project = must(await tx.project.findUnique({ where: { id } }));
    if (!transitions[project.status]?.includes(status))
      throw new HttpError(409, "当前项目无法切换到该状态");
    const updated = await tx.project.update({
      where: { id },
      data: { status },
    });
    if (status === "ARCHIVED")
      await tx.shareLink.updateMany({
        where: { projectId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    await tx.activityLog.create({
      data: {
        actorId: ownerId,
        projectId: id,
        action: status,
        resourceType: "project",
      },
    });
    return updated;
  });
}

export async function listProjects(
  ownerId: string,
  query: string,
  status: ProjectStatus | undefined,
  sort: "recent" | "shoot" | "old",
  page: number,
) {
  const where: Prisma.ProjectWhereInput = {
    ownerId,
    status,
    ...(query
      ? {
          OR: [
            { name: { contains: query, mode: "insensitive" } },
            { clientName: { contains: query, mode: "insensitive" } },
          ],
        }
      : {}),
  };
  const [total, projects] = await Promise.all([
    db.project.count({ where }),
    db.project.findMany({
      where,
      orderBy:
        sort === "shoot"
          ? [{ shootDate: { sort: "desc", nulls: "last" } }, { id: "asc" }]
          : [{ updatedAt: sort === "old" ? "asc" : "desc" }, { id: "asc" }],
      skip: (page - 1) * 24,
      take: 24,
      include: {
        _count: {
          select: { photos: { where: { processingStatus: "READY" } } },
        },
        coverPhoto: {
          select: {
            variants: {
              where: { type: "THUMB" },
              select: { storageKey: true },
            },
          },
        },
        photos: {
          where: { processingStatus: "READY" },
          orderBy: { createdAt: "asc" },
          take: 1,
          select: {
            variants: {
              where: { type: "THUMB" },
              select: { storageKey: true },
            },
          },
        },
      },
    }),
  ]);
  const selected = projects.length
    ? await db.$queryRaw<{ projectId: string; count: number }[]>`
    SELECT s."projectId", count(*)::int AS count
    FROM "PhotoSelection" p INNER JOIN "SelectionSession" s ON s.id = p."selectionSessionId"
    INNER JOIN "ShareLink" l ON l.id = s."shareLinkId"
    WHERE s."projectId" IN (${Prisma.join(projects.map((p) => p.id))})
      AND p.status = 'SELECTED' AND l."revokedAt" IS NULL
    GROUP BY s."projectId"`
    : [];
  const totals = new Map(selected.map((s) => [s.projectId, s.count]));
  return {
    total,
    projects: await Promise.all(
      projects.map(async ({ photos, coverPhoto, ...p }) => {
        const key =
          coverPhoto?.variants[0]?.storageKey ||
          photos[0]?.variants[0]?.storageKey;
        return {
          ...p,
          cover: key ? await signedImage(key) : null,
          selected: totals.get(p.id) || 0,
        };
      }),
    ),
  };
}

export async function planCleanup(
  tx: Prisma.TransactionClient,
  projectId: string,
  keys: string[],
  multipart: { key: string; uploadId: string }[] = [],
) {
  if (!keys.length) return;
  const cleanup = await tx.storageCleanup.create({
    data: { projectId, keys, multipart },
  });
  await enqueue(tx, queues.cleanup, cleanup.id);
}

export async function deleteProject(ownerId: string, projectId: string) {
  await ownedProject(ownerId, projectId);
  await db.$transaction(
    async (tx) => {
      await lockProject(tx, projectId);
      const photos = await tx.photo.findMany({
        where: { projectId },
        include: { variants: true },
      });
      const exports = await tx.exportJob.findMany({
        where: { projectId },
        select: { id: true, storageKey: true },
      });
      await planCleanup(
        tx,
        projectId,
        [
          ...photos.map((p) => p.storageKey),
          ...photos.flatMap((p) => p.variants.map((v) => v.storageKey)),
          ...exports.map(
            (job) =>
              job.storageKey || `projects/${projectId}/exports/${job.id}.zip`,
          ),
        ],
        photos.flatMap((photo) =>
          photo.uploadId
            ? [{ key: photo.storageKey, uploadId: photo.uploadId }]
            : [],
        ),
      );
      await tx.activityLog.deleteMany({ where: { projectId } });
      await tx.project.delete({ where: { id: projectId } });
    },
    { timeout: 30_000 },
  );
}
