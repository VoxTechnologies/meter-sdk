import { createBuyerPortalRedirectHandler, type MeterAuthenticatedUser } from "@meter-mcp/adapters";
import { MeterPublicApiClient } from "@meter-mcp/sdk";

export function createPortalPost(
  origin: string,
  authenticate: (request: Request) => Promise<MeterAuthenticatedUser | null>
) {
  const publicOrigin = new URL(origin).origin;
  const meter = new MeterPublicApiClient({
    baseUrl: process.env.METER_API_URL!,
    serviceId: process.env.METER_SERVICE_ID!,
    serviceApiKey: process.env.METER_SERVICE_API_KEY!,
  });
  const redirect = createBuyerPortalRedirectHandler({ meter, authenticate, origin: publicOrigin });
  return async (request: Request): Promise<Response> => {
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    if (request.headers.get("origin") !== publicOrigin) return new Response(null, { status: 403 });
    return redirect(request);
  };
}
