import { z } from "zod";
import {
  projectInput,
  projectSettings,
  projectStatuses,
} from "@/schemas/project";
import { enqueue, queues } from "@/server/jobs/queue";
import { db } from "@/server/db";
import { admin, body, HttpError, must, route, sameOrigin } from "@/server/http";
import {
  changeProjectStatus,
  deleteProject,
  lockProject,
  ownedProject,
  toProjectData,
} from "@/server/services/projects";

type Context = { params: Promise<{ id: string }> };

export function GET(request: Request, { params }: Context) {
  return route(async () =>
    ownedProject((await admin(request)).id, (await params).id),
  );
}
export function PATCH(request: Request, { params }: Context) {
  return route(async () => {
    sameOrigin(request);
    const user = await admin(request);
    const { id } = await params;
    const input = z
      .union([z.object({ status: z.enum(projectStatuses) }), projectInput])
      .parse(await body(request));
    if ("status" in input)
      return changeProjectStatus(user.id, id, input.status);
    await ownedProject(user.id, id);
    return db.$transaction(async (tx) => {
      await lockProject(tx, id);
      if (!input.allowExtraSelection) {
        const groups = await tx.photoSelection.groupBy({
          by: ["selectionSessionId"],
          where: {
            selectionSession: {
              projectId: id,
              status: "OPEN",
              shareLink: { revokedAt: null },
            },
            status: "SELECTED",
          },
          _count: { photoId: true },
        });
        if (groups.some((row) => row._count.photoId > input.selectionLimit))
          throw new HttpError(409, "当前已选精修数量超过新的项目上限");
      }
      const previous = must(await tx.project.findUnique({ where: { id } }));
      const project = await tx.project.update({
        where: { id },
        data: toProjectData(input),
      });
      if (
        input.settings.watermark &&
        !projectSettings.parse(previous.settings).watermark
      )
        await enqueue(tx, queues.watermark, id);
      return project;
    });
  });
}
export function DELETE(request: Request, { params }: Context) {
  return route(async () => {
    sameOrigin(request);
    await deleteProject((await admin(request)).id, (await params).id);
  });
}
