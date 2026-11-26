"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export function AuthUnavailable() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <div className="login-form">
      <h1>暂时无法连接工作台</h1>
      <p role="alert" className="muted">
        无法确认账号状态，请稍后重试或联系部署者检查后端与数据库。
      </p>
      <Button
        className="mt-6 w-full"
        disabled={pending}
        onClick={() => startTransition(() => router.refresh())}
      >
        {pending ? "重试中…" : "重新连接"}
      </Button>
    </div>
  );
}
