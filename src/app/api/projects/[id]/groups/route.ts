import { z } from "zod";
import { db } from "@/server/db";
import { admin, body, must, route, sameOrigin } from "@/server/http";
import { ownedProject } from "@/server/services/projects";

type Context = { params: Promise<{ id: string }> };
const groupInput = z.object({ name: z.string().trim().min(1).max(80), id: z.uuid().optional() });
export function GET(request: Request, { params }: Context) {
  return route(async () => {
    const { id } = await params;
    await ownedProject((await admin(request)).id, id);
    return db.albumGroup.findMany({ where: { projectId: id }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  });
}
export function POST(request: Request, { params }: Context) {
  return route(async () => {
    sameOrigin(request);
    const { id } = await params;
    await ownedProject((await admin(request)).id, id);
    const input = groupInput.parse(await body(request));
    if (input.id) {
      const group = must(await db.albumGroup.findFirst({ where: { id: input.id, projectId: id } }), "分组不存在");
      return db.albumGroup.update({ where: { id: group.id }, data: { name: input.name } });
    }
    return db.albumGroup.create({ data: { projectId: id, name: input.name } });
  });
}
export function DELETE(request: Request, { params }: Context) {
  return route(async () => {
    sameOrigin(request);
    const { id } = await params;
    await ownedProject((await admin(request)).id, id);
    const input = z.object({ id: z.uuid() }).parse(await body(request));
    must((await db.albumGroup.deleteMany({ where: { projectId: id, id: input.id } })).count || null, "分组不存在");
  });
}
