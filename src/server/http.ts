import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Prisma } from "@prisma/client";
import { ZodError } from "zod";
import { getAuth } from "@/server/auth";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

export function must<T>(
  value: T | null | undefined,
  message = "资源不存在",
): T {
  if (value == null) throw new HttpError(404, message);
  return value;
}

export async function admin(request?: Request) {
  const requestHeaders = request?.headers ?? (await headers());
  const session = await getAuth().api.getSession({
    headers: requestHeaders,
  });
  if (session) return session.user;
  if (request) throw new HttpError(401, "请登录摄影师后台");
  redirect("/login");
}

export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const appUrl =
    process.env.APP_URL ||
    process.env.BETTER_AUTH_URL ||
    "http://localhost:3000";
  if (origin !== new URL(appUrl).origin)
    throw new HttpError(403, "请求来源无效");
}

export async function body(request: Request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "请求格式无效");
  }
}

export function route(handler: () => Promise<unknown>) {
  return handler()
    .then((result) =>
      result instanceof Response
        ? result
        : Response.json(result ?? { ok: true }, {
            headers: { "Cache-Control": "private, no-store" },
          }),
    )
    .catch((error: unknown) => {
      if (error instanceof HttpError)
        return Response.json(
          { error: error.message, code: error.code },
          { status: error.status },
        );
      if (error instanceof ZodError)
        return Response.json(
          { error: "输入内容不符合要求", fields: error.flatten().fieldErrors },
          { status: 400 },
        );
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2002", "P2034"].includes(error.code)
      ) {
        return Response.json(
          { error: "数据已发生变化，请刷新后重试", code: "CONFLICT" },
          { status: 409 },
        );
      }
      console.error(
        "API request failed",
        error instanceof Error ? error.name : "UnknownError",
      );
      return Response.json(
        { error: "服务暂时不可用，请重试" },
        { status: 500 },
      );
    });
}
