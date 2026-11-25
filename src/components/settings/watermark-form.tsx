"use client";

import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import type { watermarkInput } from "@/schemas/workspace";

type Watermark = z.output<typeof watermarkInput>;
const positions = [
  { value: "top-left", label: "左上", className: "col-start-1 row-start-1" },
  { value: "top-right", label: "右上", className: "col-start-3 row-start-1" },
  { value: "center", label: "居中", className: "col-start-2 row-start-2" },
  { value: "bottom-left", label: "左下", className: "col-start-1 row-start-3" },
  {
    value: "bottom-right",
    label: "右下",
    className: "col-start-3 row-start-3",
  },
] as const;
const ranges = [
  { key: "opacity", label: "不透明度", min: 5, max: 95, unit: "%" },
  { key: "size", label: "尺寸（照片宽度）", min: 10, max: 75, unit: "%" },
  { key: "rotation", label: "旋转角度", min: -60, max: 60, unit: "°" },
] as const;

export function WatermarkForm({
  studioName,
  hasLogo,
  initial,
}: {
  studioName: string;
  hasLogo: boolean;
  initial: Watermark;
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{
    key: string;
    url?: string;
    error?: string;
  }>();
  const payload = JSON.stringify(values);
  const awaitingLogo = values.mode === "logo" && !hasLogo;
  useEffect(() => {
    if (awaitingLogo) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/settings/watermark-preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          signal: controller.signal,
        });
        if (!response.ok)
          throw new Error((await response.json()).error || "预览生成失败");
        const blob = await response.blob();
        if (!controller.signal.aborted)
          setPreview({ key: payload, url: URL.createObjectURL(blob) });
      } catch (cause) {
        if (!controller.signal.aborted)
          setPreview({
            key: payload,
            error: cause instanceof Error ? cause.message : "预览生成失败",
          });
      }
    }, 240);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [payload, awaitingLogo]);
  const previewUrl = preview?.url;
  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  function change<Key extends keyof Watermark>(
    key: Key,
    value: Watermark[Key],
  ) {
    setError("");
    setValues((current) => ({ ...current, [key]: value }));
  }

  return (
    <form
      className="grid gap-4 lg:max-w-5xl lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        try {
          const data = new FormData();
          data.set("scope", "watermark");
          for (const [key, value] of Object.entries(values))
            data.set(key, String(value));
          await api("/api/settings", { method: "POST", body: data });
          toast.success("水印设置已保存");
          router.refresh();
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "保存失败");
        } finally {
          setBusy(false);
        }
      }}
    >
      <section
        aria-label="水印预览"
        className="surface grid gap-3 p-4 lg:sticky lg:top-4 lg:col-start-2 lg:row-start-1"
      >
        <div>
          <h2 className="font-semibold">实时预览</h2>
          <p className="muted text-sm">
            示例背景从暗到亮，便于检查水印的可读性。
          </p>
        </div>
        <div
          aria-busy={!awaitingLogo && preview?.key !== payload}
          className="grid aspect-[21/13] min-h-28 place-items-center overflow-hidden rounded-md border bg-muted text-center text-sm"
        >
          {awaitingLogo ? (
            <p className="p-3">
              <Link href="/settings" className="underline underline-offset-4">
                前往工作室上传 PNG Logo
              </Link>
            </p>
          ) : previewUrl ? (
            <Image
              unoptimized
              src={previewUrl}
              width={840}
              height={520}
              alt="水印合成效果"
              className="h-full w-full object-contain"
            />
          ) : (
            <p className="muted p-3">{preview?.error ?? "正在生成水印预览…"}</p>
          )}
        </div>
        {previewUrl && preview.key !== payload && !awaitingLogo && (
          <p role="status" className="muted text-xs">
            正在更新预览…
          </p>
        )}
      </section>
      <fieldset
        disabled={busy}
        className="surface grid min-w-0 gap-4 p-4 lg:col-start-1 lg:row-start-1"
      >
        <div>
          <h2 className="font-semibold">项目默认水印</h2>
          <p className="muted text-sm">适用于已开启水印的客户相册。</p>
        </div>
        <div
          className="grid grid-cols-2 gap-2"
          role="group"
          aria-label="水印类型"
        >
          <Button
            type="button"
            variant={values.mode === "text" ? "secondary" : "outline"}
            aria-pressed={values.mode === "text"}
            onClick={() => change("mode", "text")}
          >
            文字
          </Button>
          <Button
            type="button"
            variant={values.mode === "logo" ? "secondary" : "outline"}
            aria-pressed={values.mode === "logo"}
            onClick={() => change("mode", "logo")}
          >
            PNG Logo
          </Button>
        </div>
        {values.mode === "text" && (
          <div className="field">
            <Label htmlFor="watermark-text">水印文字</Label>
            <Input
              id="watermark-text"
              value={values.text}
              maxLength={64}
              placeholder={studioName}
              onChange={(event) => change("text", event.target.value)}
            />
          </div>
        )}
        <div
          className="grid gap-2"
          role="group"
          aria-labelledby="watermark-position"
        >
          <p className="text-sm font-medium" id="watermark-position">
            摆放位置
          </p>
          <div className="grid grid-cols-3 grid-rows-3 gap-1.5 rounded-md border bg-muted/30 p-2">
            {positions.map(({ value, label, className }) => (
              <Button
                key={value}
                type="button"
                className={className}
                variant={values.position === value ? "default" : "outline"}
                aria-pressed={values.position === value}
                onClick={() => change("position", value)}
              >
                {label}
              </Button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant={values.position === "corners" ? "default" : "outline"}
              aria-pressed={values.position === "corners"}
              onClick={() => change("position", "corners")}
            >
              四角
            </Button>
            <Button
              type="button"
              variant={values.position === "tile" ? "default" : "outline"}
              aria-pressed={values.position === "tile"}
              onClick={() => change("position", "tile")}
            >
              平铺
            </Button>
          </div>
        </div>
        {ranges.map(({ key, label, unit, min, max }) => (
          <div key={key} className="field">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={`watermark-${key}`}>{label}</Label>
              <span className="muted text-sm tabular-nums">
                {values[key]}
                {unit}
              </span>
            </div>
            <input
              id={`watermark-${key}`}
              type="range"
              min={min}
              max={max}
              className="h-7 w-full accent-primary"
              value={values[key]}
              aria-valuetext={`${values[key]}${unit}`}
              onChange={(event) => change(key, event.target.valueAsNumber)}
            />
          </div>
        ))}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <Button disabled={busy || awaitingLogo}>
            {busy ? "保存中…" : "保存水印设置"}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
