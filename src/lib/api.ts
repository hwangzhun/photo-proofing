export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

export async function api<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...options });
  const result = await response.json();
  if (!response.ok) throw new ApiError(response.status, result.error || "请求失败", result.code);
  return result as T;
}

export function json<T>(url: string, method: string, data?: object): Promise<T> {
  return api(url, { method, ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {}) });
}

export const formatDate = (value: string | Date | null | undefined) => value ?
  new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium" }).format(new Date(value)) : "—";
