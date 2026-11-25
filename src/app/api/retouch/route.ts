import { z } from "zod";
import { admin, body, route, sameOrigin } from "@/server/http";
import { taskStatuses } from "@/schemas/retouch";
import { listTasks, taskUpdate, updateTasks } from "@/server/services/retouch";

const queryInput = z.object({
  status: z.enum(taskStatuses).optional(),
  page: z.coerce.number().int().min(1).max(5000).default(1),
});
export function GET(request: Request) {
  return route(async () => {
    const user = await admin(request);
    const query = queryInput.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return listTasks(user.id, undefined, query.status, query.page);
  });
}
export function PATCH(request: Request) {
  return route(async () => {
    sameOrigin(request);
    return updateTasks(
      (await admin(request)).id,
      taskUpdate.parse(await body(request)),
    );
  });
}
