import { z } from "zod";

export const projectSettings = z.object({
  favorite: z.boolean().default(true),
  maybe: z.boolean().default(true),
  reject: z.boolean().default(true),
  note: z.boolean().default(true),
  filename: z.boolean().default(true),
  download: z.boolean().default(false),
  watermark: z.boolean().default(false),
});
export const projectInput = z.object({
  name: z.string().trim().min(1).max(120),
  clientName: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).default(""),
  shootDate: z.iso.date().nullable().default(null),
  selectionLimit: z.number().int().min(1).max(5000).default(20),
  requireExactCount: z.boolean().default(false),
  allowExtraSelection: z.boolean().default(false),
  extraSelectionPrice: z.number().int().min(0).max(10_000_000).default(0),
  selectionDeadline: z.iso.datetime({ offset: true }).nullable().default(null),
  settings: projectSettings.default(() => projectSettings.parse({})),
});
export const projectStatuses = ["DRAFT", "WAITING", "SELECTING", "SUBMITTED", "RETOUCHING", "COMPLETED", "ARCHIVED"] as const;
export const statusLabel = {
  DRAFT: "草稿", WAITING: "等待选片", SELECTING: "选片进行中", SUBMITTED: "选片已提交",
  RETOUCHING: "精修进行中", COMPLETED: "已完成", ARCHIVED: "已归档",
};
export const selectionLabels = { UNDECIDED: "未处理", SELECTED: "已选精修", MAYBE: "待定", REJECTED: "已排除" };
export const filters = [
  ["all", "全部照片"], ["recommended", "摄影师推荐"], ["favorite", "我的收藏"], ["selected", "已选精修"],
  ["maybe", "待定"], ["rejected", "已排除"], ["notes", "有备注"],
] as const;
