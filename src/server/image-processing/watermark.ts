import sharp from "sharp";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { watermarkInput } from "@/schemas/workspace";
import { objectTarget } from "@/server/storage/targets";

const escapeMarkup = (text: string) =>
  text.replace(
    /[&<>'"]/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "'": "&apos;",
        '"': "&quot;",
      })[character] || character,
  );
export async function createWatermarker(
  workspace: {
    studioName: string;
    logo: string | null;
    defaultWatermark: unknown;
  } | null,
) {
  const options = watermarkInput.parse(workspace?.defaultWatermark || {});
  let logo: Buffer | undefined;
  if (options.mode === "logo") {
    if (!workspace?.logo) throw new Error("需要配置 PNG Logo");
    const target = await objectTarget(workspace.logo);
    const response = await target.client.send(
      new GetObjectCommand({ Bucket: target.bucket, Key: target.key }),
    );
    if (
      !response.Body ||
      !response.ContentLength ||
      response.ContentLength > 6 * 1024 ** 2
    )
      throw new Error("无效的 PNG Logo");
    logo = Buffer.from(await response.Body.transformToByteArray());
  }
  const label = options.text || workspace?.studioName || "Photo Proofing";
  return async function apply(
    image: Buffer,
    width: number,
    height: number,
    quality: number,
  ) {
    const padding = Math.max(1, Math.round(Math.min(width, height) * 0.035));
    const target = Math.max(1, Math.floor((width * options.size) / 100));
    const render = logo
      ? sharp(logo)
      : sharp({
          text: {
            text: `<span foreground="#ffffff" weight="bold">${escapeMarkup(label)}</span>`,
            rgba: true,
            font: "Noto Sans CJK SC 64",
            dpi: 110,
          },
        });
    const stamp = await render
      .resize({
        width: target,
        height: Math.max(1, Math.round(height * 0.28)),
        fit: "inside",
      })
      .png()
      .toBuffer();
    const rotated = await sharp(stamp)
      .rotate(options.rotation, { background: "#00000000" })
      .composite([
        {
          input: Buffer.from([
            255,
            255,
            255,
            Math.round(options.opacity * 2.55),
          ]),
          raw: { width: 1, height: 1, channels: 4 },
          blend: "dest-in",
          tile: true,
        },
      ])
      .png()
      .toBuffer({ resolveWithObject: true });
    const result = await sharp(rotated.data)
      .resize({
        width: Math.max(1, width - padding * 2),
        height: Math.max(1, height - padding * 2),
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .toBuffer({ resolveWithObject: true });
    const ww = result.info.width;
    const hh = result.info.height;
    const coordinate = (x: number, y: number) => ({
      input: result.data,
      left: Math.max(0, Math.min(width - ww, x)),
      top: Math.max(0, Math.min(height - hh, y)),
    });
    const left = padding;
    const right = width - ww - padding;
    const top = padding;
    const bottom = height - hh - padding;
    const positions = {
      center: [
        coordinate(Math.round((width - ww) / 2), Math.round((height - hh) / 2)),
      ],
      "top-left": [coordinate(left, top)],
      "top-right": [coordinate(right, top)],
      "bottom-left": [coordinate(left, bottom)],
      "bottom-right": [coordinate(right, bottom)],
      corners: [
        coordinate(left, top),
        coordinate(right, top),
        coordinate(left, bottom),
        coordinate(right, bottom),
      ],
      tile: [],
    };
    const overlays: ReturnType<typeof coordinate>[] =
      positions[options.position];
    if (options.position === "tile") {
      const dx = Math.max(Math.round(width / 6), Math.round(ww * 1.5), 1);
      const dy = Math.max(Math.round(height / 6), Math.round(hh * 2.1), 1);
      for (let y = top; y < height; y += dy)
        for (let x = left; x < width; x += dx) overlays.push(coordinate(x, y));
    }
    return sharp(image).composite(overlays).webp({ quality }).toBuffer();
  };
}
