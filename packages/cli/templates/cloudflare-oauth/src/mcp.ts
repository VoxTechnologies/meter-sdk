import type { BuyerProps } from './backend'
import { readBoundedText } from './body'
import { backendOrigin } from './config'

// Pass-through proxy: forward the JSON-RPC request verbatim to the backend's
// MCP endpoint and inject the buyer identity from the OAuth grant. The Worker
// re-implements no tools, so it can never drift from the backend's tool
// definitions or billing, and it never sees the Meter service key. The backend
// is expected to run its MCP endpoint statelessly. Everything it needs travels
// in the grant props (set at consent time), so this needs no `env`.
export async function proxyMcpRequest(
  request: Request,
  input: { props: BuyerProps; fetchImpl?: typeof fetch },
): Promise<Response> {
  const doFetch = input.fetchImpl ?? fetch
  const body = await readBoundedText(request.body, 1024 * 1024)
  if (body === null) return Response.json({ error: 'request_too_large' }, { status: 413 })

  const upstream = await doFetch(`${backendOrigin(input.props.backendBaseUrl)}${input.props.mcpPath}`, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
    headers: {
      'content-type': request.headers.get('content-type') ?? 'application/json',
      // A WebStandard MCP transport requires both media types even in JSON
      // mode; force them so a client that sent only JSON is not 406'd upstream.
      accept: 'application/json, text/event-stream',
      'x-meter-customer-id': input.props.customerLocalId,
      [input.props.buyerHeader]: input.props.buyerToken,
    },
    body,
  })

  if (upstream.status >= 300 && upstream.status < 400) {
    void upstream.body?.cancel().catch(() => undefined)
    return Response.json({ error: 'backend_redirect_rejected' }, { status: 502 })
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  })
}
