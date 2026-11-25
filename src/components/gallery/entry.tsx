"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { json } from "@/lib/api";

export function GalleryEntry({ token, passwordRequired }: { token: string; passwordRequired: boolean }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  return <form className="mt-6 grid gap-3" onSubmit={async e => {
    e.preventDefault(); setBusy(true); setError("");
    try { await json(`/api/gallery/${token}/session`, "POST", { password }); router.refresh(); }
    catch (error) { setError(error instanceof Error ? error.message : "连接失败，请重试"); }
    finally { setBusy(false); }
  }}>
    {passwordRequired && <div className="field"><Label htmlFor="access-password">相册访问密码</Label><Input id="access-password" type="password" autoComplete="off" required maxLength={128} value={password} onChange={e => setPassword(e.target.value)} /></div>}
    {error && <p role="alert" className="text-red-400">{error}</p>}
    <Button disabled={busy} type="submit">{busy ? "正在验证…" : "开始选片"} <ArrowRight /></Button>
  </form>;
}
