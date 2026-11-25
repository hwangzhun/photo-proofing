"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { projectInput } from "@/schemas/project";
import { json } from "@/lib/api";
import { dateTimeInput, fromWallTime } from "@/lib/dates";
import { useTimeZone } from "@/components/layout/time-zone";

export type ProjectValues = z.output<typeof projectInput>;
const formSchema = projectInput.extend({
  shootDate: z.string(),
  selectionDeadline: z.string(),
  extraSelectionPrice: z.number().min(0).max(100_000),
});
type FormValues = z.output<typeof formSchema>;
const flags = [
  ["favorite", "允许收藏"],
  ["maybe", "允许待定"],
  ["reject", "允许排除"],
  ["note", "允许文字备注"],
  ["filename", "显示原始文件名"],
  ["download", "允许下载"],
  ["watermark", "启用水印"],
] as const;

export function ProjectForm({
  id,
  values,
  onSaved,
}: {
  id?: string;
  values?: ProjectValues;
  onSaved: (id: string) => void;
}) {
  const [error, setError] = useState("");
  const timeZone = useTimeZone();
  const defaults = values || {
    name: "",
    clientName: "",
    description: "",
    shootDate: null,
    selectionLimit: 20,
    requireExactCount: false,
    allowExtraSelection: false,
    extraSelectionPrice: 0,
    selectionDeadline: null,
    settings: {
      favorite: true,
      maybe: true,
      reject: true,
      note: true,
      filename: true,
      download: false,
      watermark: false,
    },
  };
  const { register, handleSubmit, formState } = useForm<
    z.input<typeof formSchema>,
    unknown,
    FormValues
  >({
    resolver: zodResolver(formSchema),
    defaultValues: {
      ...defaults,
      shootDate: defaults.shootDate || "",
      selectionDeadline: dateTimeInput(defaults.selectionDeadline, timeZone),
      extraSelectionPrice: defaults.extraSelectionPrice / 100,
    },
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={handleSubmit(async (value) => {
        setError("");
        try {
          const data = {
            ...value,
            shootDate: value.shootDate || null,
            selectionDeadline:
              value.selectionDeadline ===
              dateTimeInput(defaults.selectionDeadline, timeZone)
                ? defaults.selectionDeadline
                : fromWallTime(value.selectionDeadline, timeZone),
            extraSelectionPrice: Math.round(value.extraSelectionPrice * 100),
          };
          const project = await json<{ id: string }>(
            id ? `/api/projects/${id}` : "/api/projects",
            id ? "PATCH" : "POST",
            data,
          );
          onSaved(project.id);
        } catch (e) {
          setError(e instanceof Error ? e.message : "保存失败");
        }
      })}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="field">
          <Label htmlFor="project-name">项目名称</Label>
          <Input
            id="project-name"
            required
            maxLength={120}
            {...register("name")}
          />
        </div>
        <div className="field">
          <Label htmlFor="client-name">客户名称</Label>
          <Input
            id="client-name"
            required
            maxLength={120}
            {...register("clientName")}
          />
        </div>
        <div className="field">
          <Label htmlFor="shoot-date">拍摄日期</Label>
          <Input type="date" id="shoot-date" {...register("shootDate")} />
        </div>
        <div className="field">
          <Label htmlFor="deadline">选片截止时间（{timeZone}）</Label>
          <Input
            type="datetime-local"
            id="deadline"
            {...register("selectionDeadline")}
          />
        </div>
      </div>
      <div className="field">
        <Label htmlFor="description">项目描述</Label>
        <Textarea
          id="description"
          maxLength={2000}
          {...register("description")}
        />
      </div>
      <fieldset className="grid gap-3 rounded-md border p-3">
        <legend className="px-1 text-sm font-medium">选片规则</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="field">
            <Label htmlFor="limit">精修数量</Label>
            <Input
              id="limit"
              type="number"
              min={1}
              max={5000}
              required
              {...register("selectionLimit", { valueAsNumber: true })}
            />
          </div>
          <div className="field">
            <Label htmlFor="price">超额单价（元）</Label>
            <Input
              id="price"
              type="number"
              min={0}
              max={100000}
              step="0.01"
              required
              {...register("extraSelectionPrice", { valueAsNumber: true })}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-4 text-sm">
          <label>
            <input
              className="mr-2"
              type="checkbox"
              {...register("requireExactCount")}
            />
            必须选满
          </label>
          <label>
            <input
              className="mr-2"
              type="checkbox"
              {...register("allowExtraSelection")}
            />
            允许超额选片
          </label>
        </div>
      </fieldset>
      <fieldset className="flex flex-wrap gap-3 rounded-md border p-3 text-sm">
        <legend className="px-1 text-sm font-medium">客户权限</legend>
        {flags.map(([key, label]) => (
          <label key={key}>
            <input
              className="mr-2"
              type="checkbox"
              {...register(`settings.${key}`)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {id && (
        <p className="muted text-xs">
          项目封面在照片管理中设置。访问密码和链接有效期在创建分享链接时设置。
        </p>
      )}
      {(error || Object.keys(formState.errors).length > 0) && (
        <p role="alert" className="text-sm text-destructive">
          {error || "请检查项目名称、客户名称、日期及数量。"}
        </p>
      )}
      <div className="flex justify-end">
        <Button disabled={formState.isSubmitting}>
          {formState.isSubmitting ? "保存中…" : id ? "保存设置" : "创建项目"}
        </Button>
      </div>
    </form>
  );
}
