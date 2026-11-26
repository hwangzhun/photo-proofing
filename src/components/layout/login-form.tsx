"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { ApiError, json } from "@/lib/api";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const schema = z.object({
  email: z.email("请输入有效的邮箱地址"),
  password: z.string().min(1, "请输入密码"),
});
const subscribeToHydration = () => () => undefined;

export function LoginForm({ initialized = false }: { initialized?: boolean }) {
  const [error, setError] = useState("");
  const hydrated = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  const router = useRouter();
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
  });
  return (
    <div className="login-form">
      <h1>登录工作台</h1>
      <p className="muted">管理拍摄项目、客户选片和精修进度。</p>
      {initialized && (
        <p role="status" className="mt-4">
          管理员已创建，请使用刚设置的邮箱和密码登录。
        </p>
      )}
      <form
        method="post"
        onSubmit={form.handleSubmit(async (values) => {
          setError("");
          try {
            await json("/api/auth/sign-in/email", "POST", values);
            router.replace("/dashboard");
            router.refresh();
          } catch (failure) {
            setError(
              failure instanceof ApiError
                ? failure.status === 429
                  ? "尝试次数过多，请稍后再试。"
                  : "邮箱或密码不正确。"
                : "连接失败，请重试。",
            );
          }
        })}
      >
        <div className="field">
          <Label htmlFor="email">邮箱</Label>
          <Input
            id="email"
            type="email"
            autoComplete="username"
            placeholder="name@studio.com"
            {...form.register("email")}
          />
          {form.formState.errors.email && (
            <p role="alert">{form.formState.errors.email.message}</p>
          )}
        </div>
        <div className="field">
          <Label htmlFor="password">密码</Label>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            {...form.register("password")}
          />
          {form.formState.errors.password && (
            <p role="alert">{form.formState.errors.password.message}</p>
          )}
        </div>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <Button
          type="submit"
          className="w-full"
          disabled={!hydrated || form.formState.isSubmitting}
        >
          {form.formState.isSubmitting ? "登录中…" : "登录后台"} <ArrowRight />
        </Button>
      </form>
    </div>
  );
}
