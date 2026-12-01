// Runtime configuration for the OAuth proxy, read from Wrangler vars. The
// Worker is fully generic — it fronts any Meter-backed service whose backend
// exposes the buyer-provisioning contract (see README) — so nothing here is
// baked into source; it all arrives as env.
export interface Env {
  OAUTH_KV: KVNamespace
  OAUTH_PROVIDER: unknown
  OAUTH_RATE_LIMIT: RateLimit
  /** Base URL of the service backend that exposes /api/mcp/... and /api/meter/customers. */
  BACKEND_BASE_URL: string
  /** MCP endpoint path to proxy, e.g. /api/mcp/fto. */
  MCP_PATH: string
  /** Buyer-token header the backend expects, e.g. x-meter-buyer-token. */
  BUYER_HEADER: string
  /** Human-readable service name shown on the consent page. */
  SERVICE_NAME: string
  ALLOW_ANONYMOUS_BUYERS?: string
  PUBLIC_MCP_URL?: string
}

export type Config = {
  backendBaseUrl: string
  mcpPath: string
  buyerHeader: string
  serviceName: string
  allowAnonymousBuyers: boolean
}

export function backendOrigin(value: string): string {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new TypeError('The OAuth backend must be an HTTPS origin')
  }
  return url.origin
}

export function publicMcpResource(url: URL, configured?: string): string | undefined {
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  const expected = `${url.origin}/mcp`
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) return undefined
  if (configured) return configured === expected ? expected : undefined
  return loopback ? expected : undefined
}

export function configFromEnv(env: Env): Config {
  const mcpPath = env.MCP_PATH || '/api/mcp'
  const buyerHeader = (env.BUYER_HEADER || 'x-meter-buyer-token').toLowerCase()
  if (!/^\/(?!\/)[^?#\\\s]*$/.test(mcpPath) || !/^(authorization|x-[a-z0-9-]+)$/.test(buyerHeader) ||
      buyerHeader === 'x-meter-customer-id') {
    throw new TypeError('Invalid OAuth backend path or buyer header')
  }
  return {
    backendBaseUrl: backendOrigin(env.BACKEND_BASE_URL),
    mcpPath,
    buyerHeader,
    serviceName: env.SERVICE_NAME || 'this service',
    allowAnonymousBuyers: env.ALLOW_ANONYMOUS_BUYERS === 'true',
  }
}
