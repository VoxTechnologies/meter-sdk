---
"@meter-mcp/sdk": patch
"@meter-mcp/adapters": patch
"@meter-mcp/cli": patch
---

Bind development MCP credentials and CLI profile keys to the intended buyer and
service. Issue OAuth grants using browser-bound consent with S256 PKCE, verify
upstream token lifetimes, and reject credential-bearing redirects. Acknowledge
forwarded webhook deliveries after delivery and support resuming a poll endpoint.

Require HTTPS for non-loopback API connections and an explicit authorization
decision before executing metered work. Preserve the result and request ID when
usage extraction fails, and prevent caching of adapter session responses.
