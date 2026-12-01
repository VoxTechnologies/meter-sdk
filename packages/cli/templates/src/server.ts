import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { registerPaidTool, type McpServerLike, type McpPaymentRequiredResult } from "@meter-mcp/mcp";
import { MeterPublicApiClient } from "@meter-mcp/sdk";
import { z } from "zod";

const meter = new MeterPublicApiClient({
  baseUrl: process.env.METER_API_URL!,
  serviceId: process.env.METER_SERVICE_ID!,
  serviceApiKey: process.env.METER_SERVICE_API_KEY!,
});

const customerId = process.env.METER_MCP_CUSTOMER_ID?.trim();
const token = process.env.METER_MCP_TOKEN;
if (!customerId || !process.env.METER_SERVICE_API_KEY || !token || !/^[a-f0-9]{64}$/.test(token)) {
  throw new Error("Configure METER_MCP_CUSTOMER_ID and a 32-byte hex METER_MCP_TOKEN");
}
const expectedAuthorization = Buffer.from(`Bearer ${token}`);

type ToolResult = { content: Array<{ type: "text"; text: string }> };

function buildMcpServer(authenticatedCustomerId: string): McpServer {
  const server = new McpServer({
    name: process.env.METER_SERVICE_ID ?? "my-service",
    version: "0.1.0",
  });

  // registerPaidTool targets the minimal `McpServerLike` shape. The official
  // McpServer.registerTool has a richer generic signature that the compiler
  // won't structurally match to it, but it IS call-compatible at runtime: it
  // invokes the handler as (parsedArgs, extra), and `extra` is the MCP
  // RequestHandlerExtra that carries requestInfo.headers. Bridge it once here;
  // every tool's pricing and handler below stays fully type-checked.
  const paidServer = server as unknown as McpServerLike<
    { text: string },
    unknown,
    ToolResult | McpPaymentRequiredResult
  >;

  registerPaidTool({
    server: paidServer,
    meter,
    name: "echo",
    definition: {
      description: "Echo the input back (flat price)",
      inputSchema: { text: z.string().max(16_384) },
    },
    billing: { customer: () => authenticatedCustomerId, credits: 1 },
    handler: async (input) => ({
      content: [{ type: "text" as const, text: input.text }],
    }),
  });

  registerPaidTool({
    server: paidServer,
    meter,
    name: "summarize",
    definition: {
      description: "Summarize text (price scales with input size)",
      inputSchema: { text: z.string().max(16_384) },
    },
    billing: {
      customer: () => authenticatedCustomerId,
      // Input-based dynamic pricing: 1 credit per started 100 chars, plus base 1.
      credits: ({ input }) => 1 + Math.ceil(input.text.length / 100),
    },
    handler: async (input) => ({
      content: [{ type: "text" as const, text: `${input.text.slice(0, 80)}...` }],
    }),
  });

  return server;
}

const port = Number(process.env.PORT ?? 8787);

createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, async (req, res) => {
  if (req.method !== "POST" || req.url !== "/mcp") {
    res.statusCode = 404;
    res.end();
    return;
  }
  const authorization = Buffer.from(req.headers.authorization ?? "");
  if (authorization.length !== expectedAuthorization.length ||
      !timingSafeEqual(authorization, expectedAuthorization)) {
    res.writeHead(401, { "www-authenticate": "Bearer", "connection": "close" }).end();
    return;
  }
  if (req.headers["x-customer-id"] !== undefined && req.headers["x-customer-id"] !== customerId) {
    res.writeHead(403, { "connection": "close" }).end();
    return;
  }
  try {
    // Stateless mode: a fresh server+transport pair per request.
    const server = buildMcpServer(customerId);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      maxRequestBodySize: 1024 * 1024,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch {
    if (res.headersSent) res.destroy();
    else res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: "mcp_request_failed" }));
  }
}).listen(port, "127.0.0.1", () => {
  console.log(`MCP server listening on http://127.0.0.1:${port}/mcp`);
});
