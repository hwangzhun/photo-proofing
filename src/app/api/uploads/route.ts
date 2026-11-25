import { admin, body, route, sameOrigin } from "@/server/http";
import { handleUpload, uploadInput } from "@/server/services/uploads";

export function POST(request: Request) {
  return route(async () => {
    sameOrigin(request);
    return handleUpload((await admin(request)).id, uploadInput.parse(await body(request)));
  });
}
