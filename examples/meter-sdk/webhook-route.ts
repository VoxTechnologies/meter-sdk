import { verifyMeterWebhookSignature } from "@meter-mcp/sdk";

type MeterEvent = { id: string; type: string };

// Use a durable unique event ID and commit it in the same transaction as the effect.
export function createWebhookPost(
  secret: string,
  processEventOnce: (event: MeterEvent) => Promise<void>
) {
  return async (request: Request): Promise<Response> => {
    const payload = new Uint8Array(await request.arrayBuffer());
    try {
      await verifyMeterWebhookSignature({
        payload,
        signature: request.headers.get("x-meter-signature") ?? "",
        secret,
      });
    } catch {
      return Response.json({ error: "invalid_signature" }, { status: 400 });
    }
    let event: Partial<MeterEvent> | null;
    try {
      event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
    } catch {
      return Response.json({ error: "invalid_event" }, { status: 400 });
    }
    if (!event || typeof event.id !== "string" || !event.id || typeof event.type !== "string") {
      return Response.json({ error: "invalid_event" }, { status: 400 });
    }
    await processEventOnce({ id: event.id, type: event.type });
    return Response.json({ received: true });
  };
}
