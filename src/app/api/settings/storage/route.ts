import { admin, body, route, sameOrigin } from "@/server/http";
import { storageInput } from "@/schemas/storage";
import { configureStorage } from "@/server/services/storage-settings";

export function POST(request: Request) {
  return route(async () => {
    sameOrigin(request);
    const user = await admin(request);
    await configureStorage(user.id, storageInput.parse(await body(request)));
  });
}
