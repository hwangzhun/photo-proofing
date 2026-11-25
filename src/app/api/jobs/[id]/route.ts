import { NextResponse } from "next/server";
import { admin, HttpError, route } from "@/server/http";
import { authorizedJob } from "@/server/services/exports";
import { signedImage } from "@/server/storage/objects";
export function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return route(async () => {
    const job = await authorizedJob(
      (await admin(request)).id,
      (await params).id,
    );
    if (new URL(request.url).searchParams.get("download") === "1") {
      if (job.status !== "READY" || !job.storageKey)
        throw new HttpError(409, "任务尚未完成");
      return NextResponse.redirect(
        await signedImage(job.storageKey, "选片导出.zip"),
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
    return {
      id: job.id,
      status: job.status,
      error: job.error,
      expiresAt: job.expiresAt,
    };
  });
}
