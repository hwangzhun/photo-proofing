import { describe, expect, test } from "vitest";
import sharp from "sharp";
import { checkQuota } from "@/server/services/selections";
import { createWatermarker } from "@/server/image-processing/watermark";
import { patchesInput } from "@/schemas/selection";

describe("选片规则", () => {
  test("保存允许未选满，提交时检查严格额度，超额取决于项目规则", () => {
    expect(() => checkQuota(1, 2, false, true, false)).not.toThrow();
    expect(() => checkQuota(1, 2, false, true, true)).toThrow("请先选满 2 张");
    expect(() => checkQuota(3, 2, false, false, false)).toThrow(
      "最多可以选择 2 张",
    );
    expect(() => checkQuota(3, 2, true, true, true)).not.toThrow();
  });
  test("同一批请求只能更新照片一次", () => {
    const photoId = "840657c1-eb5c-422e-b54a-a77e1a769f6e";
    expect(
      patchesInput.safeParse({
        revision: 1,
        changes: [
          { photoId, status: "SELECTED" },
          { photoId, status: "MAYBE" },
        ],
      }).success,
    ).toBe(false);
  });
});

test("Sharp 生成有实际像素变化的旋转和平铺文字水印", async () => {
  const input = await sharp({
    create: { width: 480, height: 320, channels: 3, background: "#283236" },
  })
    .webp()
    .toBuffer();
  for (const position of ["center", "tile"]) {
    const render = await createWatermarker({
      studioName: "明暗摄影",
      logo: null,
      defaultWatermark: {
        opacity: 50,
        position,
        rotation: position === "tile" ? -23 : 0,
      },
    });
    const marked = await render(input, 480, 320, 80);
    const pixels = await sharp(marked).stats();
    expect(pixels.channels[0].max).toBeGreaterThan(70);
    expect(pixels.channels[0].min).toBeLessThan(50);
    expect((await sharp(marked).metadata()).width).toBe(480);
  }
});

test("工作室时区用于截止时间输入，夏令时跳过的时刻会报错", async () => {
  const { dateTimeInput, fromWallTime } = await import("@/lib/dates");
  expect(dateTimeInput("2026-11-25T02:30:00Z", "Asia/Shanghai")).toBe(
    "2026-11-25T10:30",
  );
  expect(fromWallTime("2026-11-25T10:30", "Asia/Shanghai")).toBe(
    "2026-11-25T02:30:00.000Z",
  );
  expect(fromWallTime("2026-11-01T01:30", "America/New_York")).toBe(
    "2026-11-01T05:30:00.000Z",
  );
  expect(() => fromWallTime("2026-03-08T02:30", "America/New_York")).toThrow(
    "此时间在工作室时区不存在",
  );
});
