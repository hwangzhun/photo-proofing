import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { db } from "@/server/db";
import { HttpError, must } from "@/server/http";
import { selectedSubmission } from "./exports";
import { lockProject, ownedProject } from "./projects";

import { taskStatuses } from "@/schemas/retouch";
export const taskUpdate = z
  .object({
    ids: z.array(z.uuid()).min(1).max(200),
    status: z.enum(taskStatuses).optional(),
    internalNote: z.string().trim().max(2000).optional(),
  })
  .refine(
    (data) =>
      data.status !== undefined ||
      (data.internalNote !== undefined && data.ids.length === 1),
  );

export async function listTasks(
  ownerId: string,
  projectId: string | undefined,
  status: (typeof taskStatuses)[number] | undefined,
  page: number,
) {
  const where = { project: { ownerId }, projectId };
  const [groups, tasks, total] = await Promise.all([
    db.retouchTask.groupBy({ where, by: ["status"], _count: true }),
    db.retouchTask.findMany({
      where: { ...where, status },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * 60,
      take: 60,
      select: {
        id: true,
        projectId: true,
        status: true,
        internalNote: true,
        photoId: true,
        selectionSubmissionId: true,
        project: { select: { name: true } },
        photo: { select: { originalFilename: true } },
      },
    }),
    db.retouchTask.count({ where: { ...where, status } }),
  ]);
  const submissions = await Promise.all(
    [...new Set(tasks.map((row) => row.selectionSubmissionId))].map(
      async (id) => {
        const project = tasks.find(
          (row) => row.selectionSubmissionId === id,
        )!.projectId;
        return [
          id,
          new Map(
            (await selectedSubmission(project, id)).snapshot.rows.map((row) => [
              row.photoId,
              row.note,
            ]),
          ),
        ] as const;
      },
    ),
  );
  const notes = new Map(submissions);
  return {
    total,
    counts: Object.fromEntries(groups.map((row) => [row.status, row._count])),
    items: tasks.map((task) => ({
      id: task.id,
      projectId: task.projectId,
      project: task.project.name,
      status: task.status,
      internalNote: task.internalNote,
      filename: task.photo.originalFilename,
      note: notes.get(task.selectionSubmissionId)?.get(task.photoId) || "",
    })),
  };
}

export function createSubmissionTasks(
  tx: Prisma.TransactionClient,
  projectId: string,
  submissionId: string,
  photoIds: string[],
) {
  return tx.retouchTask.createMany({
    data: photoIds.map((photoId) => ({
      projectId,
      photoId,
      selectionSubmissionId: submissionId,
    })),
    skipDuplicates: true,
  });
}

export async function createTasks(
  ownerId: string,
  projectId: string,
  submissionId: string,
) {
  await ownedProject(ownerId, projectId);
  const submission = await selectedSubmission(projectId, submissionId);
  return db.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    const project = must(
      await tx.project.findUnique({ where: { id: projectId } }),
    );
    if (project.status === "ARCHIVED")
      throw new HttpError(409, "已归档项目不能生成修图任务");
    const photos = await tx.photo.findMany({
      where: {
        projectId,
        id: {
          in: submission.snapshot.rows
            .filter((row) => row.status === "SELECTED")
            .map((row) => row.photoId),
        },
      },
      select: { id: true },
    });
    if (!photos.length)
      throw new HttpError(409, "此提交没有可用于生成任务的精修照片");
    const result = await createSubmissionTasks(
      tx,
      projectId,
      submissionId,
      photos.map((photo) => photo.id),
    );
    if (
      project.status === "SUBMITTED" ||
      (result.count && project.status === "COMPLETED")
    )
      await tx.project.update({
        where: { id: projectId },
        data: { status: "RETOUCHING" },
      });
    return result;
  });
}

export async function updateTasks(
  ownerId: string,
  data: z.output<typeof taskUpdate>,
  projectId?: string,
) {
  const ids = [...new Set(data.ids)];
  return db.$transaction(async (tx) => {
    const items = await tx.retouchTask.findMany({
      where: { id: { in: ids }, projectId, project: { ownerId } },
      select: { id: true, projectId: true },
    });
    if (items.length !== ids.length) throw new HttpError(404, "修图任务不存在");
    const projects = [...new Set(items.map((item) => item.projectId))].sort();
    for (const id of projects) await lockProject(tx, id);
    const result = await tx.retouchTask.updateMany({
      where: {
        id: { in: ids },
        projectId,
        project: { ownerId, status: { not: "ARCHIVED" } },
      },
      data: {
        status: data.status,
        internalNote: data.internalNote,
        completedAt: data.status
          ? data.status === "DONE"
            ? new Date()
            : null
          : undefined,
      },
    });
    if (result.count !== ids.length)
      throw new HttpError(409, "任务已归档或删除");
    if (data.status)
      for (const id of projects) {
        const remaining = await tx.retouchTask.count({
          where: { projectId: id, status: { not: "DONE" } },
        });
        await tx.project.updateMany({
          where: { id, status: remaining ? "COMPLETED" : "RETOUCHING" },
          data: { status: remaining ? "RETOUCHING" : "COMPLETED" },
        });
      }
    return result;
  });
}
