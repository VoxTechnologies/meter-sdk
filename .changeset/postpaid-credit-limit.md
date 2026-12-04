---
"@meter-mcp/sdk": patch
"@meter-mcp/mcp": patch
---

Handle the post-paid credit limit. A 402 with `error: "credit_limit_exceeded"`
is now recognized by `isMeterCreditLimitExceededPayload`, and
`meterErrorToMcpResult` returns it as an MCP error result instead of rethrowing.
`topUpUrl` on `payment_required` is optional, matching the server, and the MCP
message no longer ends in `undefined` when it is absent. The bundled OpenAPI
contract is updated to 1.10.0.
