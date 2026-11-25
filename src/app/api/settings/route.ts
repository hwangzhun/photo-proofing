import { admin, HttpError, route, sameOrigin } from "@/server/http";
import { studioInput, watermarkInput } from "@/schemas/workspace";
import { updateWorkspace } from "@/server/services/workspace";

export function POST(request: Request) {
  return route(async () => {
    sameOrigin(request);
    const user = await admin(request);
    const length = Number(request.headers.get("content-length"));
    if (!Number.isFinite(length) || length <= 0 || length > 6 * 1024 ** 2)
      throw new HttpError(413, "设置文件最多 5 MB");
    const form = await request.formData();
    const scope = form.get("scope");
    if (scope !== null && scope !== "studio" && scope !== "watermark")
      throw new HttpError(400, "设置分类无效");
    const studio =
      scope !== "watermark"
        ? studioInput.parse({
            studioName: form.get("studioName"),
            timezone: form.get("timezone"),
          })
        : {};
    const watermark =
      scope !== "studio"
        ? {
            watermark: watermarkInput.parse({
              mode: form.get("mode"),
              text: form.get("text"),
              position: form.get("position"),
              opacity: form.get("opacity"),
              size: form.get("size"),
              rotation: form.get("rotation"),
            }),
          }
        : {};
    const logo = scope !== "watermark" && form.get("logo");
    await updateWorkspace(
      user.id,
      { ...studio, ...watermark },
      logo instanceof File && logo.size ? logo : undefined,
      scope !== "watermark" && form.get("clearLogo") === "on",
    );
  });
}
