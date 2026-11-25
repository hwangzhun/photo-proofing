"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { Copy, ExternalLink, Link2, QrCode } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { api, json } from "@/lib/api";
import { formatDate, fromWallTime } from "@/lib/dates";
import { useTimeZone } from "@/components/layout/time-zone";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

export type ShareRow = {
  id: string;
  expiresAt: string | null;
  revokedAt: string | null;
  url: string | null;
  hasPassword: boolean;
  session: {
    id: string;
    name: string;
    status: "OPEN" | "SUBMITTED";
    selected: number;
    submittedAt: string | null;
  } | null;
};

export function SharePanel({
  projectId,
  projectClient,
  archived,
}: {
  projectId: string;
  projectClient: string;
  archived: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const timeZone = useTimeZone();
  const endpoint = `/api/projects/${projectId}/share`;
  const query = useQuery({
    queryKey: ["shares", projectId],
    queryFn: () => api<ShareRow[]>(endpoint),
    refetchInterval: 20000,
  });
  async function run(data: object) {
    setBusy(true);
    setError("");
    try {
      await json(endpoint, "POST", data);
      await query.refetch();
      router.refresh();
      if (open) setOpen(false);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "操作失败";
      if (open) setError(message);
      else toast.error(message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="surface">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
        <div>
          <h2 className="font-semibold">客户分享链接</h2>
          <p className="muted mt-1 text-xs">每条链接对应一份独立选片记录。</p>
        </div>
        {!archived && (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button>
                <Link2 /> 创建分享链接
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>创建分享链接</DialogTitle>
              </DialogHeader>
              <form
                className="grid gap-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  const expires = String(form.get("expires"));
                  try {
                    void run({
                      action: "create",
                      clientName: form.get("client"),
                      password: form.get("password"),
                      expiresAt: fromWallTime(expires, timeZone),
                    });
                  } catch (cause) {
                    setError(
                      cause instanceof Error
                        ? cause.message
                        : "请输入有效的日期及时间",
                    );
                  }
                }}
              >
                <div className="field">
                  <Label htmlFor="share-client">客户名称</Label>
                  <Input
                    id="share-client"
                    name="client"
                    defaultValue={projectClient}
                    maxLength={120}
                  />
                </div>
                <div className="field">
                  <Label htmlFor="share-password">访问密码（可选）</Label>
                  <Input
                    id="share-password"
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    maxLength={128}
                  />
                </div>
                <div className="field">
                  <Label htmlFor="share-expiry">
                    链接有效期（{timeZone}，可选）
                  </Label>
                  <Input
                    id="share-expiry"
                    name="expires"
                    type="datetime-local"
                  />
                </div>
                {error && (
                  <p role="alert" className="text-destructive text-sm">
                    {error}
                  </p>
                )}
                <Button disabled={busy}>{busy ? "创建中…" : "生成链接"}</Button>
              </form>
            </DialogContent>
          </Dialog>
        )}
      </div>
      {query.isPending ? (
        <p className="p-4 text-sm">正在加载分享链接…</p>
      ) : query.isError ? (
        <div className="empty">
          <strong>无法加载分享链接</strong>
          <Button variant="outline" onClick={() => query.refetch()}>
            重试
          </Button>
        </div>
      ) : !query.data?.length ? (
        <div className="empty">
          <Link2 size={24} />
          <strong>暂无分享链接</strong>
        </div>
      ) : (
        <ul>
          {query.data.map((link) => (
            <li
              key={link.id}
              className="flex flex-wrap items-center justify-between gap-3 border-b p-4 last:border-0"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <strong className="truncate text-sm">
                    {link.session?.name || projectClient}
                  </strong>
                  <Badge variant="outline">
                    {link.revokedAt
                      ? "已撤销"
                      : !link.url
                        ? "已过期"
                        : link.session?.status === "SUBMITTED"
                          ? "已提交"
                          : "可访问"}
                  </Badge>
                </div>
                <p className="muted mt-1 text-xs">
                  已选 {link.session?.selected || 0} 张 ·{" "}
                  {link.hasPassword ? "有访问密码" : "凭链接访问"}
                  {link.expiresAt &&
                    ` · 有效至 ${formatDate(link.expiresAt, timeZone, true)}`}
                </p>
              </div>
              {link.url && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(link.url!);
                        toast.success("已复制客户链接");
                      } catch {
                        setQr(link.url);
                      }
                    }}
                  >
                    <Copy /> 复制链接
                  </Button>
                  <Button
                    size="icon"
                    variant="outline"
                    onClick={() => setQr(link.url)}
                    aria-label="访问二维码"
                  >
                    <QrCode />
                  </Button>
                  <a
                    className={buttonVariants({
                      size: "icon",
                      variant: "outline",
                    })}
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label="预览客户页面"
                  >
                    <ExternalLink />
                  </a>
                  {link.session?.status === "SUBMITTED" && (
                    <Button
                      size="sm"
                      disabled={busy}
                      variant="outline"
                      onClick={() => run({ action: "reopen", id: link.id })}
                    >
                      重新开放选片
                    </Button>
                  )}
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button size="sm" disabled={busy} variant="ghost">
                        撤销链接
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>撤销这个链接？</AlertDialogTitle>
                        <AlertDialogDescription>
                          客户之后无法再通过这个链接进入相册。历史记录可在工作台查看。
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => run({ action: "revoke", id: link.id })}
                        >
                          确认撤销
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog open={!!qr} onOpenChange={(value) => !value && setQr(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>客户链接和二维码</DialogTitle>
          </DialogHeader>
          {qr && (
            <>
              <div className="mx-auto w-fit bg-white p-4">
                <QRCodeSVG value={qr} size={180} />
              </div>
              <Input
                aria-label="客户选片链接"
                readOnly
                value={qr}
                onFocus={(e) => e.target.select()}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
