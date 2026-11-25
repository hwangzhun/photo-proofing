import { z } from "zod";
import { admin, body, route, sameOrigin } from "@/server/http";
import {
  archiveFormat,
  attachment,
  createDownload,
  downloadFormat,
  requestArchive,
  selectedSubmission,
} from "@/server/services/exports";
import { ownedProject } from "@/server/services/projects";

const identity = z.object({ projectId: z.uuid(), submissionId: z.uuid() });
export function GET(request: Request) {
  return route(async () => {
    const user = await admin(request);
    const input = identity
      .extend({ format: downloadFormat })
      .parse(Object.fromEntries(new URL(request.url).searchParams));
    await ownedProject(user.id, input.projectId);
    const result = await createDownload(
      await selectedSubmission(input.projectId, input.submissionId),
      input.format,
    );
    return new Response(
      typeof result.data === "string"
        ? result.data
        : new Uint8Array(result.data),
      {
        headers: {
          "Content-Type": result.mime,
          "Content-Disposition": attachment(result.filename),
          "Cache-Control": "private, no-store",
        },
      },
    );
  });
}
export function POST(request: Request) {
  return route(async () => {
    sameOrigin(request);
    const user = await admin(request);
    const data = identity
      .extend({ type: archiveFormat })
      .parse(await body(request));
    const job = await requestArchive(
      user.id,
      data.projectId,
      data.submissionId,
      data.type,
    );
    return { id: job.id, status: job.status };
  });
}
