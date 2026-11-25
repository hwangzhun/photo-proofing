import { z } from "zod";
import { admin, body, route, sameOrigin } from "@/server/http";
import { taskStatuses } from "@/schemas/retouch";
import {
  createTasks,
  listTasks,
  taskUpdate,
  updateTasks,
} from "@/server/services/retouch";
import { ownedProject } from "@/server/services/projects";

type Context = { params: Promise<{ id: string }> };
const queryInput = z.object({
  status: z.enum(taskStatuses).optional(),
  page: z.coerce.number().int().min(1).max(5000).default(1),
});
export function GET(request: Request, { params }: Context) {
  return route(async () => {
    const user = await admin(request);
    const { id } = await params;
    await ownedProject(user.id, id);
    const query = queryInput.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return listTasks(user.id, id, query.status, query.page);
  });
}
export function POST(request: Request, { params }: Context) {
  return route(async () => {
    sameOrigin(request);
    const user = await admin(request);
    const { submissionId } = z
      .object({ submissionId: z.uuid() })
      .parse(await body(request));
    return createTasks(user.id, (await params).id, submissionId);
  });
}
export function PATCH(request: Request, { params }: Context) {
  return route(async () => {
    sameOrigin(request);
    return updateTasks(
      (await admin(request)).id,
      taskUpdate.parse(await body(request)),
      (await params).id,
    );
  });
}
