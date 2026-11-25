import { Prisma, type Photo, type VariantType } from "@prisma/client";
import { z } from "zod";
import { db } from "@/server/db";
import { HttpError, must } from "@/server/http";
import { signedImage } from "@/server/storage/objects";
import { lockProject, ownedProject, planCleanup } from "./projects";

export const photoQuery = z.object({
  cursor: z.uuid().optional(),
  q: z.string().trim().max(240).default(""),
  sort: z.enum(["name", "capture", "upload"]).default("name"),
  group: z.uuid().optional(),
  filter: z
    .enum([
      "all",
      "recommended",
      "favorite",
      "selected",
      "maybe",
      "rejected",
      "notes",
    ])
    .default("all"),
  hideRejected: z.enum(["1", "0"]).optional(),
  session: z.uuid().optional(),
});
type PhotoQuery = z.output<typeof photoQuery>;
export function photoOrder(
  sort: PhotoQuery["sort"],
): Prisma.PhotoOrderByWithRelationInput[] {
  return [
    sort === "capture"
      ? { capturedAt: { sort: "asc", nulls: "last" } }
      : sort === "upload"
        ? { createdAt: "desc" }
        : { originalFilename: "asc" },
    { id: "asc" },
  ];
}
export function photoFilter(
  filter: PhotoQuery["filter"],
  sessionId: string | undefined,
  hideRejected?: boolean,
): Prisma.PhotoWhereInput {
  const criteria: Partial<
    Record<PhotoQuery["filter"], Prisma.PhotoSelectionWhereInput>
  > = {
    favorite: { isFavorite: true },
    selected: { status: "SELECTED" },
    maybe: { status: "MAYBE" },
    rejected: { status: "REJECTED" },
    notes: { note: { not: "" } },
  };
  return {
    AND: [
      ...(filter === "recommended" ? [{ isRecommended: true }] : []),
      ...(criteria[filter]
        ? [
            {
              selections: {
                some: {
                  selectionSessionId: sessionId || "no-session",
                  ...criteria[filter],
                },
              },
            },
          ]
        : []),
      ...(hideRejected && filter !== "rejected"
        ? [
            {
              selections: {
                none: {
                  selectionSessionId: sessionId || "no-session",
                  status: "REJECTED" as const,
                },
              },
            },
          ]
        : []),
    ],
  };
}

export async function listPhotos(
  projectId: string,
  input: PhotoQuery,
  options: {
    sessionId?: string;
    customer?: boolean;
    watermark?: boolean;
    offset?: number;
  } = {},
) {
  const { sessionId, customer, watermark, offset } = options;
  const thumb: VariantType = watermark ? "WATERMARK_THUMB" : "THUMB";
  if (
    input.cursor &&
    !(await db.photo.count({ where: { id: input.cursor, projectId } }))
  )
    throw new HttpError(409, "照片列表已更改，请重新加载");
  const where: Prisma.PhotoWhereInput = {
    projectId,
    groupId: input.group,
    ...(customer
      ? {
          processingStatus: "READY",
          ...(watermark ? { variants: { some: { type: thumb } } } : {}),
        }
      : {}),
    ...(input.q
      ? { originalFilename: { contains: input.q, mode: "insensitive" } }
      : {}),
    ...photoFilter(input.filter, sessionId, input.hideRejected === "1"),
  };
  const rows = await db.photo.findMany({
    where,
    orderBy: photoOrder(input.sort),
    take: 61,
    ...(input.cursor
      ? { cursor: { id: input.cursor }, skip: 1 }
      : { skip: offset }),
    include: {
      group: { select: { name: true } },
      variants: {
        where: { type: thumb },
        select: { storageKey: true, width: true, height: true },
      },
      selections: {
        where: { selectionSessionId: sessionId || "no-session" },
        select: { status: true, isFavorite: true, note: true },
      },
    },
  });
  const items = await Promise.all(
    rows.slice(0, 60).map(async (p) => {
      const variant = p.variants[0];
      return {
        id: p.id,
        filename: p.originalFilename,
        groupId: p.groupId,
        group: p.group?.name || null,
        width: variant?.width || p.width || 4,
        height: variant?.height || p.height || 3,
        thumb: variant ? await signedImage(variant.storageKey) : null,
        recommended: p.isRecommended,
        status: p.processingStatus,
        error: customer ? null : p.processingError,
        capturedAt: p.capturedAt,
        selection: p.selections[0] || {
          status: "UNDECIDED" as const,
          isFavorite: false,
          note: "",
        },
      };
    }),
  );
  return { items, nextCursor: rows.length > 60 ? rows[59].id : null };
}

export const photoAction = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("delete"),
    ids: z.array(z.uuid()).min(1).max(500),
    confirmSelections: z.boolean().default(false),
  }),
  z.object({
    action: z.literal("group"),
    ids: z.array(z.uuid()).min(1).max(500),
    groupId: z.uuid().nullable(),
  }),
  z.object({
    action: z.literal("recommend"),
    ids: z.array(z.uuid()).min(1).max(500),
    recommend: z.boolean(),
  }),
  z.object({ action: z.literal("cover"), photoId: z.uuid() }),
]);

export async function managePhotos(
  ownerId: string,
  projectId: string,
  input: z.output<typeof photoAction>,
) {
  await ownedProject(ownerId, projectId);
  return db.$transaction(
    async (tx) => {
      await lockProject(tx, projectId);
      const ids = "ids" in input ? [...new Set(input.ids)] : [input.photoId];
      const photos = await tx.photo.findMany({
        where: { projectId, id: { in: ids } },
        include: { variants: true, _count: { select: { selections: true } } },
      });
      if (photos.length !== ids.length)
        throw new HttpError(404, "所选照片不存在");
      if (input.action === "delete") {
        if (
          photos.some(
            (p) =>
              p.processingStatus === "UPLOADING" ||
              p.processingStatus === "QUEUED",
          )
        )
          throw new HttpError(409, "请等待上传及处理完成后删除");
        const linked = photos.filter((p) => p._count.selections).length;
        if (linked && !input.confirmSelections)
          throw new HttpError(
            409,
            `有 ${linked} 张照片含客户标记。删除会移除现有标记和修图任务，历史提交保留文件名及备注。`,
            "CONFIRM_SELECTIONS",
          );
        await planCleanup(
          tx,
          projectId,
          photos.flatMap((p) => [
            p.storageKey,
            ...p.variants.map((v) => v.storageKey),
          ]),
        );
        await tx.photo.deleteMany({ where: { projectId, id: { in: ids } } });
        if (linked)
          await tx.selectionSession.updateMany({
            where: { projectId, status: "OPEN" },
            data: { revision: { increment: 1 } },
          });
      } else if (input.action === "cover") {
        if (photos[0].processingStatus !== "READY")
          throw new HttpError(409, "请先等待照片处理完成");
        await tx.project.update({
          where: { id: projectId },
          data: { coverPhotoId: input.photoId },
        });
      } else if (input.action === "group") {
        if (input.groupId)
          must(
            await tx.albumGroup.findFirst({
              where: { id: input.groupId, projectId },
            }),
            "分组不存在",
          );
        await tx.photo.updateMany({
          where: { id: { in: ids }, projectId },
          data: { groupId: input.groupId },
        });
      } else {
        await tx.photo.updateMany({
          where: { id: { in: ids }, projectId },
          data: { isRecommended: input.recommend },
        });
      }
      await tx.activityLog.create({
        data: {
          actorId: ownerId,
          projectId,
          resourceType: "photo",
          action: input.action,
          resourceId: ids.length === 1 ? ids[0] : undefined,
        },
      });
    },
    { timeout: 20_000 },
  );
}

export async function photoLink(
  photo: Photo,
  variant: VariantType | "ORIGINAL",
  download: boolean | string = false,
) {
  const key =
    variant === "ORIGINAL"
      ? photo.storageKey
      : must(
          await db.photoVariant.findUnique({
            where: { photoId_type: { photoId: photo.id, type: variant } },
          }),
          "图片版本暂不可用",
        ).storageKey;
  return signedImage(
    key,
    typeof download === "string"
      ? download
      : download
        ? variant === "ORIGINAL"
          ? photo.originalFilename
          : photo.filenameStem + ".webp"
        : undefined,
  );
}
