import { z } from "zod";
import { db } from "@/server/db";
import { admin, body, must, route, sameOrigin } from "@/server/http";
import { listPhotos, managePhotos, photoAction, photoLink, photoQuery } from "@/server/services/photos";
import { ownedProject } from "@/server/services/projects";

type Context = { params: Promise<{ id: string }> };
const media = z.object({ photo: z.uuid(), v: z.enum(["THUMB", "PREVIEW", "HD", "ORIGINAL"]).default("HD") });

export function GET(request: Request, { params }: Context) {
  return route(async () => {
    const { id } = await params;
    await ownedProject((await admin(request)).id, id);
    const query = new URL(request.url).searchParams;
    if (query.has("photo")) {
      const input = media.parse(Object.fromEntries(query));
      const photo = must(await db.photo.findFirst({ where: { id: input.photo, projectId: id, processingStatus: "READY" } }), "照片不存在");
      return Response.redirect(await photoLink(photo, input.v, input.v === "ORIGINAL"), 307);
    }
    const input = photoQuery.parse(Object.fromEntries(query));
    if (input.session) must(await db.selectionSession.findFirst({ where: { id: input.session, projectId: id } }), "客户会话不存在");
    return listPhotos(id, input, { sessionId: input.session });
  });
}
export function PATCH(request: Request, { params }: Context) {
  return route(async () => {
    sameOrigin(request);
    return managePhotos((await admin(request)).id, (await params).id, photoAction.parse(await body(request)));
  });
}
