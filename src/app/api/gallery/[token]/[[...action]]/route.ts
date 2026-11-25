import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { db } from "@/server/db";
import { body, HttpError, must, route, sameOrigin } from "@/server/http";
import { listPhotos, photoLink, photoQuery } from "@/server/services/photos";
import {
  authenticateShare,
  findShare,
  requireClient,
  shareCookie,
} from "@/server/services/shares";
import {
  applySelections,
  gallerySettings,
  submitSelections,
  summary,
} from "@/server/services/selections";
import { patchesInput, revisionInput } from "@/schemas/selection";

type Context = { params: Promise<{ token: string; action?: string[] }> };
const photoRequest = z.object({
  photo: z.uuid(),
  v: z.enum(["THUMB", "PREVIEW", "HD"]).default("PREVIEW"),
  download: z.literal("1").optional(),
});

export function GET(request: Request, { params }: Context) {
  return route(async () => {
    const { token, action } = await params;
    const link = await findShare(token);
    requireClient(link, (await cookies()).get(shareCookie(link.id))?.value);
    if (!action?.length || action.join("/") === "selections")
      return summary(link);
    if (action.join("/") !== "photos") throw new HttpError(404, "资源不存在");
    const settings = gallerySettings(link);
    const query = new URL(request.url).searchParams;
    if (query.has("photo")) {
      const input = photoRequest.parse(Object.fromEntries(query));
      if (input.download && !settings.download)
        throw new HttpError(403, "此相册未开放下载");
      const photo = must(
        await db.photo.findFirst({
          where: {
            id: input.photo,
            projectId: link.projectId,
            processingStatus: "READY",
          },
        }),
        "照片不存在",
      );
      const variant = settings.watermark
        ? (`WATERMARK_${input.v}` as const)
        : input.v;
      const download = input.download
        ? settings.filename || "照片.webp"
        : false;
      return NextResponse.redirect(await photoLink(photo, variant, download), {
        headers: { "Cache-Control": "private, no-store" },
      });
    }
    const input = photoQuery.parse(Object.fromEntries(query));
    const page = await listPhotos(
      link.projectId,
      {
        ...input,
        q: settings.filename ? input.q : "",
        sort:
          !settings.filename && input.sort === "name" ? "upload" : input.sort,
      },
      {
        sessionId: link.selection.id,
        customer: true,
        watermark: settings.watermark,
      },
    );
    return {
      ...page,
      items: page.items.map((photo) => ({
        ...photo,
        filename: settings.filename ? photo.filename : null,
      })),
    };
  });
}

export function POST(request: Request, { params }: Context) {
  return route(async () => {
    sameOrigin(request);
    const { token, action } = await params;
    const link = await findShare(token);
    const operation = action?.join("/");
    if (operation === "session") {
      const input = z
        .object({ password: z.string().max(128).default("") })
        .parse(await body(request));
      const ip =
        request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ||
        "local";
      const session = await authenticateShare(link, input.password, ip);
      const response = NextResponse.json({ ok: true });
      response.cookies.set(shareCookie(link.id), session.value, {
        httpOnly: true,
        sameSite: "lax",
        secure: (process.env.APP_URL || "").startsWith("https://"),
        path: "/",
        maxAge: session.maxAge,
      });
      return response;
    }
    const cookie = (await cookies()).get(shareCookie(link.id))?.value;
    requireClient(link, cookie);
    if (operation === "submit")
      return submitSelections(
        token,
        link,
        cookie,
        revisionInput.parse(await body(request)).revision,
      );
    if (operation === "selections" || operation === "selections/batch") {
      const input = patchesInput.parse(await body(request));
      return applySelections(
        token,
        link,
        cookie,
        input.revision,
        input.changes,
      );
    }
    throw new HttpError(404, "资源不存在");
  });
}
