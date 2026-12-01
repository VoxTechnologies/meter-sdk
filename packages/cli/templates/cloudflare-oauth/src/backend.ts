import { readBoundedText } from './body'
import { backendOrigin } from './config'

// Thin client for the service backend's Meter customer surface. The Worker owns
// no billing logic — buyer tokens are minted by the backend, and MCP tool calls
// pass straight through (see mcp.ts). The backend must expose:
//   POST /api/meter/customers                     -> { buyerToken }
//   POST /api/meter/customers/:id/token           -> { buyerToken, expiresIn }
// authenticated by the configured buyer-token header.

// The backend config travels INSIDE the grant props so the refresh callback
// (which the OAuth library invokes without `env`, and which can run on a cold
// isolate before any request populated a global) can always re-mint from props
// alone. Dropping this is what breaks re-mint on idle, low-traffic workers.
export type BuyerProps = {
  customerLocalId: string
  buyerToken: string
  buyerTokenExpiresAt?: number
  backendBaseUrl: string
  mcpPath: string
  buyerHeader: string
}

async function readJson(res: Response): Promise<unknown> {
  try {
    const body = await readBoundedText(res.body, 16 * 1024)
    return body === null ? undefined : JSON.parse(body)
  } catch {
    return undefined
  }
}

export async function provisionBuyer(input: {
  backendBaseUrl: string
  fetchImpl?: typeof fetch
  consentHandle?: string
}): Promise<{ customerLocalId: string; buyerToken: string } | null> {
  const doFetch = input.fetchImpl ?? fetch
  const id = input.consentHandle
    ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.consentHandle))))
        .slice(0, 16).map((byte) => byte.toString(16).padStart(2, '0')).join('')
    : crypto.randomUUID()
  const customerLocalId = `oauth-${id}`
  const res = await doFetch(`${backendOrigin(input.backendBaseUrl)}/api/meter/customers`, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: { accept: 'application/json', 'content-type': 'application/json', 'idempotency-key': customerLocalId },
    body: JSON.stringify({ customerLocalId, name: `MCP OAuth buyer ${customerLocalId.slice(0, 14)}` }),
  })
  if (!res.ok) {
    void res.body?.cancel().catch(() => undefined)
    return null
  }
  const payload = (await readJson(res)) as { buyerToken?: string } | undefined
  if (!payload || typeof payload.buyerToken !== 'string') return null
  return { customerLocalId, buyerToken: payload.buyerToken }
}

// Exchanges a valid current buyer token for a fresh short-lived one. Doubles as
// validation: a 401 means the (customerLocalId, buyerToken) pair is invalid.
export async function mintShortLivedToken(input: {
  backendBaseUrl: string
  buyerHeader: string
  customerLocalId: string
  buyerToken: string
  ttlSeconds: number
  fetchImpl?: typeof fetch
}): Promise<{ buyerToken: string; expiresAt: number } | null> {
  const doFetch = input.fetchImpl ?? fetch
  if (input.customerLocalId === '.' || input.customerLocalId === '..') return null
  const requestedAt = Date.now()
  const res = await doFetch(
    `${backendOrigin(input.backendBaseUrl)}/api/meter/customers/${encodeURIComponent(input.customerLocalId)}/token`,
    {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        [input.buyerHeader]: input.buyerToken,
      },
      body: JSON.stringify({ ttlSeconds: input.ttlSeconds }),
    },
  )
  if (!res.ok) {
    void res.body?.cancel().catch(() => undefined)
    return null
  }
  const payload = (await readJson(res)) as { buyerToken?: unknown; expiresIn?: unknown } | undefined
  if (typeof payload?.buyerToken !== 'string' || !payload.buyerToken ||
      typeof payload.expiresIn !== 'number' || !Number.isSafeInteger(payload.expiresIn) ||
      payload.expiresIn < 60 || payload.expiresIn > input.ttlSeconds) return null
  return { buyerToken: payload.buyerToken, expiresAt: requestedAt + payload.expiresIn * 1000 }
}
