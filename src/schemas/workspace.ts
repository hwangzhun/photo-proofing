import { z } from "zod";
export const watermarkInput = z.object({
  mode: z.enum(["text", "logo"]).default("text"),
  text: z.string().trim().max(64).default(""),
  position: z
    .enum([
      "center",
      "top-left",
      "top-right",
      "bottom-left",
      "bottom-right",
      "corners",
      "tile",
    ])
    .default("bottom-right"),
  opacity: z.coerce.number().int().min(5).max(95).default(40),
  size: z.coerce.number().int().min(10).max(75).default(28),
  rotation: z.coerce.number().int().min(-60).max(60).default(0),
});
export const studioInput = z.object({
  studioName: z.string().trim().min(1).max(100),
  timezone: z
    .string()
    .max(100)
    .refine((value) => {
      try {
        new Intl.DateTimeFormat("zh-CN", { timeZone: value });
        return true;
      } catch {
        return false;
      }
    }),
});
export const workspaceInput = studioInput.extend({ watermark: watermarkInput });
