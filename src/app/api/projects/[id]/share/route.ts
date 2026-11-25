import { admin, body, route, sameOrigin } from "@/server/http";
import { listShares, manageShare, shareInput } from "@/server/services/shares";
type Context = { params: Promise<{ id: string }> };
export function GET(request: Request, { params }: Context) {
  return route(async () => listShares((await admin(request)).id, (await params).id));
}
export function POST(request: Request, { params }: Context) {
  return route(async () => {
    sameOrigin(request);
    return manageShare((await admin(request)).id, (await params).id, shareInput.parse(await body(request)));
  });
}
