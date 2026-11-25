"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
export function WorkspaceForm({
  studioName,
  timezone,
  logo,
}: {
  studioName: string;
  timezone: string;
  logo: string | null;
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
          const form = event.currentTarget;
          await api("/api/settings", {
            method: "POST",
            body: new FormData(form),
          });
          form.reset();
          toast.success("工作室设置已保存");
          router.refresh();
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "保存失败");
        } finally {
          setBusy(false);
        }
      }}
    >
      <input type="hidden" name="scope" value="studio" />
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
