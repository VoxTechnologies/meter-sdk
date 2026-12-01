# Meter SDK examples

- `basic-usage.ts`: protect arbitrary work with prepaid credits.
- `mcp-tool.ts`: register an MCP tool with dynamic billing attribution.
- `nextjs-billing-route.ts`: wire the POST route to server-side session validation and a configured public origin before issuing a hosted portal redirect.
- `webhook-route.ts`: verify signed webhook bytes and supply a durable transaction keyed by event ID.
- `ai-cost.ts`: attach AI tokens and versioned model pricing to a committed transaction.

Install the relevant public packages and provide Meter credentials through
server-side environment variables before adapting these snippets.
