import type { CliContext } from "../context.js";
import { CliError, loadCliConfig, matchesConnection, saveCliConfig, secureEndpoint } from "../config.js";
import { emit, safeTerminalText } from "../output.js";

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

export async function runCall(
  ctx: CliContext,
  opts: {
    tool: string;
    args?: string;
    customer?: string;
    url?: string;
    directToken?: string;
    grantCredits?: number;
    fetchImpl?: typeof fetch;
  }
): Promise<void> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const customer = opts.customer ?? "cli-test";
  if (
    opts.grantCredits !== undefined &&
    !(Number.isSafeInteger(opts.grantCredits) && opts.grantCredits > 0)
  ) {
    throw new CliError("--grant must be a positive integer");
  }
  let toolArgs: Record<string, unknown>;
  try {
    toolArgs = JSON.parse(opts.args ?? "{}") as Record<string, unknown>;
  } catch {
    throw new CliError("--args must be valid JSON");
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  let targetUrl: URL;
  if (opts.url) {
    targetUrl = secureEndpoint(opts.url);
    headers["x-customer-id"] = customer;
    if (opts.directToken) headers.authorization = `Bearer ${opts.directToken}`;
  } else {
    const { integration, gatewayUrl } = await ctx.client.getIntegration();
    if (!integration?.gatewayEnabled) {
      throw new CliError(
        "gateway is not enabled for this service; pass --url <your local MCP server URL> instead"
      );
    }
    targetUrl = secureEndpoint(gatewayUrl);
    if (targetUrl.origin !== secureEndpoint(ctx.connection.baseUrl).origin) {
      throw new CliError("Meter returned a gateway on a different origin");
    }
    headers.authorization = `Bearer ${await ensureBuyerKey(ctx, customer, opts.grantCredits ?? 1000)}`;
  }

  const response = await fetchImpl(targetUrl, {
    method: "POST",
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: opts.tool, arguments: toolArgs },
    }),
  });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new CliError("MCP endpoint returned a redirect");
  }
  const rpc = (await parseJsonRpcResponse(response)) as {
    result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean; _meta?: { meter?: unknown } };
    error?: { message?: string };
  };
  if (rpc.error) throw new CliError(`tool call failed: ${safeTerminalText(rpc.error.message ?? "unknown error")}`);

  const lines: string[] = [];
  for (const item of rpc.result?.content ?? []) {
    lines.push(safeTerminalText(item.text ?? JSON.stringify(item)));
  }
  if (rpc.result?.isError) lines.unshift("Tool returned an error result:");
  const meterMeta = rpc.result?._meta && (rpc.result._meta as { meter?: unknown }).meter;
  if (meterMeta) lines.push(`meter: ${JSON.stringify(meterMeta)}`);

  let balance: number | undefined;
  try {
    const { account } = await ctx.client.getCustomerCredits(customer);
    balance = account.balanceCredits;
    lines.push(`Balance for ${safeTerminalText(customer)}: ${balance} credits`);
  } catch {
    ctx.io.err("Tool call completed, but the balance could not be retrieved.");
  }
  emit(ctx, lines, { result: rpc.result, balance, customer });
}

async function ensureBuyerKey(ctx: CliContext, customer: string, grantCredits: number): Promise<string> {
  if (customer === "cli-test" && ctx.connection.testCustomerApiKey) {
    return ctx.connection.testCustomerApiKey;
  }
  const created = await ctx.client.upsertCustomer({
    customerLocalId: customer,
    name: customer,
    initialCredits: grantCredits,
  });
  if (!created.apiKey) {
    throw new CliError(
      `customer "${customer}" exists but returned no API key; pass --url for a local server or use a fresh --customer id`
    );
  }
  if (customer === "cli-test") {
    // Buyer keys are one-time secrets; cache the test customer's key in the profile.
    const config = loadCliConfig(ctx.configPath);
    const profile = config.profiles[ctx.connection.profileName];
    if (profile && matchesConnection(profile, ctx.connection)) {
      profile.testCustomerApiKey = created.apiKey;
      saveCliConfig(config, ctx.configPath);
    }
  }
  return created.apiKey;
}

async function parseJsonRpcResponse(response: Response): Promise<unknown> {
  const eventStream = response.headers.get("content-type")?.includes("text/event-stream");
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new CliError("MCP response exceeds the size limit");
      }
      text += decoder.decode(value, { stream: true });
      if (eventStream) {
        let separator: RegExpExecArray | null;
        while ((separator = /\r?\n\r?\n/.exec(text)) !== null) {
          const message = sseResult(text.slice(0, separator.index));
          if (message !== undefined) {
            void reader.cancel().catch(() => undefined);
            return message;
          }
          text = text.slice(separator.index + separator[0].length);
        }
      }
    }
  } finally {
    reader?.releaseLock();
  }
  text += decoder.decode();
  if (eventStream) {
    const message = sseResult(text);
    if (message === undefined) throw new CliError(`MCP stream closed without a tool response (HTTP ${response.status})`);
    return message;
  }
  if (!text) throw new CliError(`empty response (HTTP ${response.status})`);
  return JSON.parse(text);
}

function sseResult(event: string): unknown {
  const data = event.split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).replace(/^ /, ""))
    .join("\n");
  if (!data) return undefined;
  const message: unknown = JSON.parse(data);
  if (message && typeof message === "object" && "id" in message && message.id === 1 &&
      ("result" in message || "error" in message)) return message;
  return undefined;
}
