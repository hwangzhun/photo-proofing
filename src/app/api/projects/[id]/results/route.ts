import { z } from "zod";
import { db } from "@/server/db";
import { admin, must, route } from "@/server/http";
import { listPhotos, photoFilter, photoQuery } from "@/server/services/photos";
import { selectedSubmission } from "@/server/services/exports";
import { ownedProject } from "@/server/services/projects";
import { signedImage } from "@/server/storage/objects";
const input = z.object({
  submission: z.uuid().optional(),
  session: z.uuid().optional(),
  q: z.string().trim().max(240).default(""),
  filter: z
    .enum(["all", "selected", "favorite", "maybe", "rejected", "notes"])
    .default("all"),
  page: z.coerce.number().int().min(1).max(5000).default(1),
});
export function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return route(async () => {
    const { id } = await params;
    await ownedProject((await admin(request)).id, id);
    const query = input.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    const [submissions, sessions, jobs] = await Promise.all([
      db.selectionSubmission.findMany({
        where: { projectId: id },
        orderBy: { submittedAt: "desc" },
        select: {
          id: true,
          selectionSessionId: true,
          version: true,
          submittedAt: true,
          selectionSession: { select: { clientName: true } },
        },
      }),
      db.selectionSession.findMany({
        where: { projectId: id },
        select: { id: true, clientName: true, status: true },
      }),
      db.exportJob.findMany({
        where: { projectId: id, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: "desc" },
        take: 6,
        select: { id: true, type: true, status: true, error: true },
      }),
    ]);
    if (query.session && !query.submission) {
      must(
        sessions.find((session) => session.id === query.session),
        "客户会话不存在",
      );
      const opts = {
        sessionId: query.session,
        customer: true,
        offset: (query.page - 1) * 60,
      };
      const photoInput = photoQuery.parse({ q: query.q, filter: query.filter });
      const where = {
        projectId: id,
        processingStatus: "READY" as const,
        ...(query.q
          ? {
              originalFilename: {
                contains: query.q,
                mode: "insensitive" as const,
              },
            }
          : {}),
        ...photoFilter(query.filter, query.session),
      };
      const [page, total, selected] = await Promise.all([
        listPhotos(id, photoInput, opts),
        db.photo.count({ where }),
        db.photoSelection.findMany({
          where: { selectionSessionId: query.session, status: "SELECTED" },
          orderBy: { photo: { originalFilename: "asc" } },
          select: { photo: { select: { originalFilename: true } } },
        }),
      ]);
      return {
        total,
        filenameList: selected.map((row) => row.photo.originalFilename),
        items: page.items.map((row) => ({
          photoId: row.id,
          filename: row.filename,
          group: row.group,
          thumbnail: row.thumb,
          ...row.selection,
          statusRetouch: null,
          submittedAt: null,
        })),
      };
    }
    if (!query.submission) return { submissions, sessions, jobs };
    const result = await selectedSubmission(id, query.submission);
    const filtered = result.snapshot.rows.filter(
      (row) =>
        (!query.q ||
          row.filename.toLowerCase().includes(query.q.toLowerCase())) &&
        (query.filter === "all" ||
          (query.filter === "selected" && row.status === "SELECTED") ||
          (query.filter === "favorite" && row.isFavorite) ||
          (query.filter === "maybe" && row.status === "MAYBE") ||
          (query.filter === "rejected" && row.status === "REJECTED") ||
          (query.filter === "notes" && !!row.note)),
    );
    const rows = filtered.slice((query.page - 1) * 60, query.page * 60);
    const photos = await db.photoVariant.findMany({
      where: {
        photoId: { in: rows.map((row) => row.photoId) },
        type: "THUMB",
        photo: { projectId: id },
      },
    });
    const images = new Map(
      photos.map((photo) => [photo.photoId, photo.storageKey]),
    );
    const status = new Map(
      result.tasks.map((task) => [task.photoId, task.status]),
    );
    return {
      submissions,
      sessions,
      jobs,
      total: filtered.length,
      filenameList: result.snapshot.rows
        .filter((row) => row.status === "SELECTED")
        .map((row) => row.filename),
      items: await Promise.all(
        rows.map(async (row) => ({
          ...row,
          thumbnail: images.has(row.photoId)
            ? await signedImage(images.get(row.photoId)!)
            : null,
          statusRetouch: status.get(row.photoId) || null,
          submittedAt: result.submittedAt,
        })),
      ),
    };
  });
}
