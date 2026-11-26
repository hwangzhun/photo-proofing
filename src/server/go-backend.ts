import { ApiError } from "@/lib/api";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

function backendURL(path: string) {
  const origin = process.env.GO_BACKEND_URL;
  if (!origin) throw new Error("Go 后端未配置");
  if (!path.startsWith("/api/") || path.includes("\\")) {
    throw new Error("无效的后端接口路径");
  }
  return new URL(path, origin);
}

export function goSession() {
  return goRead<{ user: { id: string; name: string; email: string } } | null>(
    "/api/auth/get-session",
  );
}

export function goSetupStatus() {
  return goRead<{ initialized: boolean; tokenConfigured: boolean }>(
    "/api/auth/setup-status",
  );
}

export async function goRead<T>(path: string): Promise<T> {
  const cookie = (await headers()).get("cookie");
  const url = backendURL(path);
  const response = await fetch(url, {
    headers: cookie ? { cookie } : undefined,
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) {
    const result = (await response.json()) as { error?: string; code?: string };
    throw new ApiError(
      response.status,
      result.error || "请求失败",
      result.code,
    );
  }
  return (await response.json()) as T;
}

export async function adminRead<T>(path: string): Promise<T> {
  try {
    return await goRead<T>(path);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect("/login");
    throw error;
  }
}
