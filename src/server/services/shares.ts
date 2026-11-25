import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/server/db";
import { HttpError, must } from "@/server/http";
import { lockProject, ownedProject } from "./projects";

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
function key(purpose: string) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32)
    throw new Error("请配置有效的 BETTER_AUTH_SECRET");
  return createHmac("sha256", secret).update(purpose).digest();
}
function encrypt(token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    key("proofing-share-storage"),
    iv,
  );
  return Buffer.concat([
    iv,
    cipher.update(token),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}
function decrypt(value: string) {
  const bytes = Buffer.from(value, "base64url");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    key("proofing-share-storage"),
    bytes.subarray(0, 12),
  );
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([
    cipher.update(bytes.subarray(12, -16)),
    cipher.final(),
  ]).toString();
}
export const shareCookie = (linkId: string) =>
  "proofing_" + linkId.replaceAll("-", "");
const sessionLifetime = 60 * 60 * 24 * 7;
export function cookieValue(
  linkId: string,
  sessionId: string,
  linkExpiry: Date | null,
) {
  const expires = Math.min(
    Math.floor(Date.now() / 1000) + sessionLifetime,
    linkExpiry ? Math.floor(linkExpiry.getTime() / 1000) : Infinity,
  );
  const message = `${linkId}.${sessionId}.${expires}`;
  return {
    value: `${message}.${createHmac("sha256", key("proofing-share-session")).update(message).digest("base64url")}`,
    maxAge: expires - Math.floor(Date.now() / 1000),
  };
}
export function cookieValid(
  value: string | undefined,
  linkId: string,
  sessionId: string,
) {
  if (!value || value.length > 180) return false;
  const [link, session, expires, signature, extra] = value.split(".");
  if (
    extra ||
    link !== linkId ||
    session !== sessionId ||
    !/^\d{10}$/.test(expires || "") ||
    Number(expires) <= Date.now() / 1000 ||
    !tokenPattern.test(signature || "")
  )
    return false;
  const expected = createHmac("sha256", key("proofing-share-session"))
    .update(`${link}.${session}.${expires}`)
    .digest();
  return timingSafeEqual(expected, Buffer.from(signature, "base64url"));
}
const linkInclude = {
  selection: true,
  project: { include: { owner: { select: { workspace: true } } } },
} satisfies Prisma.ShareLinkInclude;
export async function findShare(
  token: string,
  connection: Prisma.TransactionClient = db,
) {
  if (!tokenPattern.test(token)) throw new HttpError(404, "此选片链接已失效");
  const link = await connection.shareLink.findUnique({
    where: { tokenHash: hash(token) },
    include: linkInclude,
  });
  if (
    !link ||
    !link.selection ||
    link.revokedAt ||
    (link.expiresAt && link.expiresAt <= new Date()) ||
    link.project.status === "ARCHIVED" ||
    link.project.status === "DRAFT"
  )
    throw new HttpError(404, "此选片链接已失效");
  return { ...link, selection: link.selection };
}
export type ActiveShare = Awaited<ReturnType<typeof findShare>>;
export const liveShare = (now: Date): Prisma.ShareLinkWhereInput => ({
  revokedAt: null,
  OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
});
export function requireClient(link: ActiveShare, cookie: string | undefined) {
  if (!cookieValid(cookie, link.id, link.selection.id))
    throw new HttpError(401, "请先验证相册访问权限");
}

async function limitAttempt(identifier: string, max: number) {
  const rateKey = createHmac("sha256", key("proofing-rate-limit"))
    .update(identifier)
    .digest("hex");
  const [record] = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "GalleryRateLimit" ("key", "count", "expiresAt") VALUES (${rateKey}, 1, now() + interval '15 minutes')
    ON CONFLICT ("key") DO UPDATE SET
    "count" = CASE WHEN "GalleryRateLimit"."expiresAt" <= now() THEN 1 ELSE "GalleryRateLimit"."count" + 1 END,
    "expiresAt" = CASE WHEN "GalleryRateLimit"."expiresAt" <= now() THEN now() + interval '15 minutes' ELSE "GalleryRateLimit"."expiresAt" END
    RETURNING count`;
  if (record.count > max) throw new HttpError(429, "尝试次数过多，请稍后重试");
}
export async function authenticateShare(
  link: ActiveShare,
  password: string,
  ip: string,
) {
  if (link.passwordHash) {
    await limitAttempt(`ip:${ip}`, 30);
    await limitAttempt(`link:${link.id}:${ip}`, 8);
    if (!(await verifyPassword({ hash: link.passwordHash, password })))
      throw new HttpError(403, "访问密码不正确");
  }
  return cookieValue(link.id, link.selection.id, link.expiresAt);
}

export const shareInput = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    password: z.string().max(128).default(""),
    clientName: z.string().trim().max(120).default(""),
    expiresAt: z.iso.datetime({ offset: true }).nullable().default(null),
  }),
  z.object({ action: z.enum(["revoke", "reopen"]), id: z.uuid() }),
]);
function shareUrl(token: string) {
  return new URL(
    "/gallery/" + token,
    process.env.APP_URL || "http://localhost:3000",
  ).href;
}

export async function listShares(ownerId: string, projectId: string) {
  await ownedProject(ownerId, projectId);
  const records = await db.shareLink.findMany({
    where: { projectId },
    orderBy: { createdAt: "desc" },
    include: {
      selection: {
        include: {
          _count: { select: { photos: { where: { status: "SELECTED" } } } },
        },
      },
    },
  });
  return records.map((x) => ({
    id: x.id,
    hasPassword: !!x.passwordHash,
    expiresAt: x.expiresAt,
    revokedAt: x.revokedAt,
    createdAt: x.createdAt,
    url:
      !x.revokedAt && (!x.expiresAt || x.expiresAt > new Date())
        ? shareUrl(decrypt(x.encryptedToken))
        : null,
    session: x.selection
      ? {
          id: x.selection.id,
          name: x.selection.clientName,
          status: x.selection.status,
          submittedAt: x.selection.submittedAt,
          selected: x.selection._count.photos,
        }
      : null,
  }));
}

export async function manageShare(
  ownerId: string,
  projectId: string,
  input: z.output<typeof shareInput>,
) {
  await ownedProject(ownerId, projectId);
  if (input.action === "create") {
    const passwordHash = input.password
      ? await hashPassword(input.password)
      : null;
    const token = randomBytes(32).toString("base64url");
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (expiresAt && expiresAt <= new Date())
      throw new HttpError(400, "链接有效期必须晚于当前时间");
    return db.$transaction(async (tx) => {
      await lockProject(tx, projectId);
      const project = must(
        await tx.project.findUnique({ where: { id: projectId } }),
      );
      if (project.status === "ARCHIVED")
        throw new HttpError(409, "已归档项目不能创建链接");
      const link = await tx.shareLink.create({
        data: {
          projectId,
          tokenHash: hash(token),
          encryptedToken: encrypt(token),
          passwordHash,
          expiresAt,
          selection: {
            create: {
              projectId,
              clientName: input.clientName || project.clientName,
            },
          },
        },
      });
      if (project.status === "DRAFT")
        await tx.project.update({
          where: { id: projectId },
          data: { status: "WAITING" },
        });
      await tx.activityLog.create({
        data: {
          actorId: ownerId,
          projectId,
          action: "CREATE_SHARE",
          resourceType: "share",
          resourceId: link.id,
        },
      });
      return { id: link.id, url: shareUrl(token) };
    });
  }
  return db.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    const link = must(
      await tx.shareLink.findFirst({
        where: { id: input.id, projectId },
        include: { selection: true, project: true },
      }),
      "分享链接不存在",
    );
    if (input.action === "revoke") {
      await tx.shareLink.update({
        where: { id: link.id },
        data: { revokedAt: link.revokedAt || new Date() },
      });
      if (["WAITING", "SELECTING"].includes(link.project.status)) {
        const open = await tx.selectionSession.count({
          where: {
            projectId,
            status: "OPEN",
            shareLink: liveShare(new Date()),
          },
        });
        if (!open) {
          const [hasSubmission, hasPendingTasks] = await Promise.all([
            tx.selectionSubmission.count({ where: { projectId } }),
            tx.retouchTask.count({
              where: { projectId, status: { not: "DONE" } },
            }),
          ]);
          await tx.project.update({
            where: { id: projectId },
            data: {
              status: hasPendingTasks
                ? "RETOUCHING"
                : hasSubmission
                  ? "SUBMITTED"
                  : "DRAFT",
            },
          });
        }
      }
    } else {
      const selection = must(link.selection);
      if (
        link.revokedAt ||
        (link.expiresAt && link.expiresAt <= new Date()) ||
        link.project.status === "ARCHIVED" ||
        selection.status !== "SUBMITTED"
      )
        throw new HttpError(409, "此选片会话无法重新开放");
      if (
        link.project.selectionDeadline &&
        link.project.selectionDeadline <= new Date()
      )
        throw new HttpError(409, "请先更新项目选片截止时间");
      await tx.selectionSession.update({
        where: { id: selection.id },
        data: { status: "OPEN", submittedAt: null, revision: { increment: 1 } },
      });
      await tx.project.update({
        where: { id: projectId },
        data: { status: "SELECTING" },
      });
    }
    await tx.activityLog.create({
      data: {
        actorId: ownerId,
        projectId,
        action: input.action === "revoke" ? "REVOKE_SHARE" : "REOPEN_SELECTION",
        resourceType: "share",
        resourceId: link.id,
      },
    });
  });
}
