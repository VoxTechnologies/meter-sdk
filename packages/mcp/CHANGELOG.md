# @meter-mcp/mcp

## 0.4.2

### Patch Changes

- ac9629d: Handle the post-paid credit limit. A 402 with `error: "credit_limit_exceeded"`
  is now recognized by `isMeterCreditLimitExceededPayload`, and
  `meterErrorToMcpResult` returns it as an MCP error result instead of rethrowing.
  `topUpUrl` on `payment_required` is optional, matching the server, and the MCP
  message no longer ends in `undefined` when it is absent. The bundled OpenAPI
  contract is updated to 1.10.0.
- Updated dependencies [ac9629d]
- Updated dependencies [a36637e]
  - @meter-mcp/sdk@0.4.2

## 0.4.1

### Patch Changes

- @meter-mcp/sdk@0.4.1

## 0.4.0

### Patch Changes

- @meter-mcp/sdk@0.4.0

## 0.3.0

### Patch Changes

- @meter-mcp/sdk@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [438038d]
- Updated dependencies [fdc6358]
  - @meter-mcp/sdk@0.2.0

## 0.1.1

### Patch Changes

- Publish the public Meter SDK packages from the `@meter-mcp` scope using npm trusted publishing.
- Updated dependencies
  - @meter-mcp/sdk@0.1.1

## 0.1.0

- Initial public MCP paid-tool wrapper and billing error translation.
