import { z } from "zod";
import { projectInput, projectStatuses } from "@/schemas/project";
import { db } from "@/server/db";
import { admin, body, route, sameOrigin } from "@/server/http";
import { listProjects, toProjectData } from "@/server/services/projects";

const params = z.object({
  q: z.string().trim().max(120).default(""), status: z.enum(projectStatuses).optional(),
  sort: z.enum(["recent", "shoot", "old"]).default("recent"), page: z.coerce.number().int().min(1).max(5000).default(1),
});

export function GET(request: Request) {
  return route(async () => {
    const user = await admin(request);
    const { q, status, sort, page } = params.parse(Object.fromEntries(new URL(request.url).searchParams));
    return listProjects(user.id, q, status, sort, page);
  });
}

export function POST(request: Request) {
  return route(async () => {
    sameOrigin(request);
    const user = await admin(request);
    const project = toProjectData(projectInput.parse(await body(request)));
    return db.project.create({ data: { ...project, ownerId: user.id } });
  });
}
