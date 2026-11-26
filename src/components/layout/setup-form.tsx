"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { ApiError, json } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const schema = z
  .object({
    token: z
      .string()
      .regex(/^[a-fA-F0-9]{64}$/, "请输入部署者提供的 64 位安装码"),
    name: z
      .string()
      .trim()
      .min(1, "请输入管理员名称")
      .max(100, "名称最多 100 个字符"),
    email: z.email("请输入有效的邮箱地址").max(254, "邮箱地址过长"),
    password: z
      .string()
      .min(15, "密码至少 15 个字符")
      .max(128, "密码最多 128 个字符"),
    confirmPassword: z.string(),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "两次输入的密码不一致",
  });
const subscribeToHydration = () => () => undefined;

export function SetupForm({ tokenConfigured }: { tokenConfigured: boolean }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [initialized, setInitialized] = useState(false);
  const hydrated = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { name: "摄影师" },
  });
  const fields = [
    {
      name: "token",
      label: "一次性安装码",
      type: "password",
      autoComplete: "off",
      maxLength: 64,
    },
    {
      name: "name",
      label: "管理员名称",
      type: "text",
      autoComplete: "name",
      maxLength: 100,
    },
    {
      name: "email",
      label: "邮箱",
      type: "email",
      autoComplete: "username",
      maxLength: 254,
    },
    {
      name: "password",
      label: "密码",
      type: "password",
      autoComplete: "new-password",
      maxLength: 128,
    },
    {
      name: "confirmPassword",
      label: "确认密码",
      type: "password",
      autoComplete: "new-password",
      maxLength: 128,
    },
  ] as const;
  return (
    <div className="login-form">
      <h1>初始化工作台</h1>
      <p className="muted">
        使用部署者提供的安装码创建首个管理员。密码须为 15～128 个字符。
      </p>
      {!tokenConfigured ? (
        <div className="mt-6 space-y-4">
          <p role="alert">
            尚未配置有效安装码，请部署者设置服务端 SETUP_TOKEN_HASH 并重启 API。
          </p>
          <Button className="w-full" onClick={() => router.refresh()}>
            重新检查
          </Button>
        </div>
      ) : (
        <form
          method="post"
          onSubmit={form.handleSubmit(async (values) => {
            setError("");
            try {
              await json("/api/auth/setup", "POST", {
                token: values.token,
                name: values.name,
                email: values.email,
                password: values.password,
              });
              form.reset();
              router.replace("/login?initialized=1");
              router.refresh();
            } catch (failure) {
              if (
                failure instanceof ApiError &&
                failure.code === "ALREADY_INITIALIZED"
              ) {
                form.reset();
                setInitialized(true);
              }
              setError(
                failure instanceof ApiError
                  ? failure.message
                  : "连接失败，请重试。",
              );
            }
          })}
        >
          <fieldset
            disabled={!hydrated || form.formState.isSubmitting || initialized}
            className="grid min-w-0 gap-4"
          >
            {fields.map((field) => (
              <div className="field" key={field.name}>
                <Label htmlFor={field.name}>{field.label}</Label>
                <Input
                  id={field.name}
                  type={field.type}
                  autoComplete={field.autoComplete}
                  maxLength={field.maxLength}
                  aria-invalid={!!form.formState.errors[field.name]}
                  aria-describedby={
                    form.formState.errors[field.name]
                      ? `${field.name}-error`
                      : undefined
                  }
                  {...form.register(field.name)}
                />
                {form.formState.errors[field.name] && (
                  <p id={`${field.name}-error`} role="alert">
                    {form.formState.errors[field.name]?.message}
                  </p>
                )}
              </div>
            ))}
            <Button type="submit" className="w-full">
              {form.formState.isSubmitting ? "正在创建…" : "创建管理员"}
            </Button>
          </fieldset>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {initialized && (
            <Link href="/login" className="underline">
              前往登录
            </Link>
          )}
        </form>
      )}
    </div>
  );
}
