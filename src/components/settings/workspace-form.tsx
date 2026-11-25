"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import type { z } from "zod";
import { api } from "@/lib/api";
import type { watermarkInput } from "@/schemas/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const positions = [
  ["center", "居中"],
  ["top-left", "左上角"],
  ["top-right", "右上角"],
  ["bottom-left", "左下角"],
  ["bottom-right", "右下角"],
  ["corners", "四角"],
  ["tile", "平铺"],
] as const;
export function WorkspaceForm({
  studioName,
  timezone,
  logo,
  watermark,
}: {
  studioName: string;
  timezone: string;
  logo: string | null;
  watermark: z.output<typeof watermarkInput>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="surface grid max-w-2xl gap-5 p-5"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
          await api("/api/settings", {
            method: "POST",
            body: new FormData(event.currentTarget),
          });
          toast.success("工作室设置已保存");
          router.refresh();
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "保存失败");
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="field">
          <Label htmlFor="studioName">工作室名称</Label>
          <Input
            id="studioName"
            name="studioName"
            defaultValue={studioName}
            maxLength={100}
            required
          />
        </div>
        <div className="field">
          <Label htmlFor="timezone">工作室时区</Label>
          <Input
            id="timezone"
            name="timezone"
            defaultValue={timezone}
            required
          />
        </div>
      </div>
      <div className="field">
        <Label htmlFor="logo">工作室 Logo（PNG，5 MB 内）</Label>
        {logo && (
          // eslint-disable-next-line @next/next/no-img-element -- Private, downscaled logo.
          <img
            src={logo}
            alt="当前工作室 Logo"
            className="h-12 max-w-40 object-contain"
          />
        )}
        <Input id="logo" name="logo" type="file" accept="image/png" />
        {logo && (
          <label className="text-sm">
            <input type="checkbox" className="mr-2" name="clearLogo" />
            移除现有 Logo
          </label>
        )}
      </div>
      <fieldset className="grid gap-3 rounded-md border p-4">
        <legend className="px-1 text-sm font-medium">项目默认水印</legend>
        <p className="muted text-xs">
          项目设置中启用水印后，Worker 会为客户生成带水印的图片。
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="field">
            <Label htmlFor="mode">水印内容</Label>
            <Select name="mode" defaultValue={watermark.mode}>
              <SelectTrigger id="mode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="text">文字</SelectItem>
                <SelectItem value="logo">工作室 PNG Logo</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="field">
            <Label htmlFor="text">水印文字</Label>
            <Input
              id="text"
              name="text"
              defaultValue={watermark.text}
              maxLength={64}
              placeholder="默认使用工作室名称"
            />
          </div>
          <div className="field">
            <Label htmlFor="position">位置</Label>
            <Select name="position" defaultValue={watermark.position}>
              <SelectTrigger id="position">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {positions.map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="field">
            <Label htmlFor="opacity">不透明度（%）</Label>
            <Input
              id="opacity"
              name="opacity"
              type="number"
              min={5}
              max={95}
              defaultValue={watermark.opacity}
              required
            />
          </div>
          <div className="field">
            <Label htmlFor="size">尺寸（照片宽度的 %）</Label>
            <Input
              id="size"
              name="size"
              type="number"
              min={10}
              max={75}
              defaultValue={watermark.size}
              required
            />
          </div>
          <div className="field">
            <Label htmlFor="rotation">旋转角度（°）</Label>
            <Input
              id="rotation"
              name="rotation"
              type="number"
              min={-60}
              max={60}
              defaultValue={watermark.rotation}
              required
            />
          </div>
        </div>
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <Button disabled={busy}>{busy ? "保存中…" : "保存工作室设置"}</Button>
      </div>
    </form>
  );
}
