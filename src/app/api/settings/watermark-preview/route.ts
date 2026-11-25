import sharp from "sharp";
import { admin, body, HttpError, route, sameOrigin } from "@/server/http";
import { db } from "@/server/db";
import { watermarkInput } from "@/schemas/workspace";
import { createWatermarker } from "@/server/image-processing/watermark";

const width = 840;
const height = 520;
const pixels = Buffer.alloc(width * height);
for (let index = 0; index < pixels.length; index++) {
  const horizontal = (index % width) / (width - 1);
  const vertical = Math.floor(index / width) / (height - 1);
  pixels[index] = Math.round(34 + 184 * (0.68 * horizontal + 0.32 * vertical));
}

export function POST(request: Request) {
  return route(async () => {
    sameOrigin(request);
    const { id: ownerId } = await admin(request);
    const length = Number(request.headers.get("content-length"));
    if (!Number.isInteger(length) || length <= 0 || length > 8192)
      throw new HttpError(413, "预览设置大小无效");
    const defaultWatermark = watermarkInput.parse(await body(request));
    const workspace = await db.workspaceSettings.findUnique({
      where: { ownerId },
      select: { studioName: true, logo: true },
    });
    if (defaultWatermark.mode === "logo" && !workspace?.logo)
      throw new HttpError(422, "请先在工作室设置上传 PNG Logo");
    const apply = await createWatermarker({
      studioName: workspace?.studioName ?? "摄影工作室",
      logo: workspace?.logo ?? null,
      defaultWatermark,
    });
    const background = await sharp(pixels, {
      raw: { width, height, channels: 1 },
    })
      .png()
      .toBuffer();
    const result = await apply(background, width, height, 82);
    return new Response(new Uint8Array(result), {
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": "private, no-store",
      },
    });
  });
}
