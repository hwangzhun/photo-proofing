import { admin, HttpError, route, sameOrigin } from "@/server/http";
import { workspaceInput } from "@/schemas/workspace";
import { updateWorkspace } from "@/server/services/workspace";

export function POST(request: Request) {
  return route(async () => {
    sameOrigin(request);
    const user = await admin(request);
    const length = Number(request.headers.get("content-length"));
    if (!Number.isFinite(length) || length <= 0 || length > 6 * 1024 ** 2)
      throw new HttpError(413, "设置文件最多 5 MB");
    const form = await request.formData();
    const data = workspaceInput.parse({
      studioName: form.get("studioName"),
      timezone: form.get("timezone"),
      watermark: {
        mode: form.get("mode"),
        text: form.get("text"),
        position: form.get("position"),
        opacity: form.get("opacity"),
        size: form.get("size"),
        rotation: form.get("rotation"),
      },
    });
    const logo = form.get("logo");
    await updateWorkspace(
      user.id,
      data,
      logo instanceof File && logo.size ? logo : undefined,
      form.get("clearLogo") === "on",
    );
  });
}
