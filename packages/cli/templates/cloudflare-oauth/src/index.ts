import OAuthProvider, { AuthorizationError, type OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { configFromEnv, publicMcpResource, type Config, type Env as BaseEnv } from './config'
import { escapeHtml, renderConsentPage, renderProvisionedPage } from './consent'
import { mintShortLivedToken, provisionBuyer, type BuyerProps } from './backend'
import { proxyMcpRequest } from './mcp'
import { readBoundedText } from './body'
import { ACCESS_TOKEN_TTL_SECONDS, refreshBuyerProps, SHORT_TOKEN_TTL_SECONDS } from './refresh'

type Env = Omit<BaseEnv, 'OAUTH_PROVIDER'> & { OAUTH_PROVIDER: OAuthHelpers }

function html(body: string, status = 200, headers = new Headers()): Response {
  headers.set('content-type', 'text/html; charset=utf-8')
  headers.set('cache-control', 'no-store')
  headers.set('referrer-policy', 'no-referrer')
  headers.set('x-content-type-options', 'nosniff')
  headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
  return new Response(body, { status, headers })
}

async function handleAuthorizeGet(request: Request, env: Env, cfg: Config): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER
  const authRequest = await oauth.parseAuthRequest(request)
  if (authRequest.responseType !== 'code' || authRequest.codeChallengeMethod !== 'S256' || !authRequest.codeChallenge) {
    return html('<p>An authorization code request with S256 PKCE is required.</p>', 400)
  }
  const details = await oauth.describeConsent(authRequest)
  const consent = await oauth.beginConsent(authRequest)
  return html(renderConsentPage({
    serviceName: cfg.serviceName,
    details,
    handle: consent.handle,
    allowProvision: cfg.allowAnonymousBuyers,
  }), 200, consent.headers)
}

async function handleAuthorizePost(request: Request, env: Env, cfg: Config): Promise<Response> {
  if (request.headers.get('origin') !== new URL(request.url).origin) {
    return html('<p>Invalid authorization origin.</p>', 403)
  }
  if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
    return html('<p>Unsupported authorization form.</p>', 415)
  }
  const body = await readBoundedText(request.body, 8192)
  if (body === null) return html('<p>Authorization form is too large.</p>', 413)
  const form = new URLSearchParams(body)
  const handle = form.get('handle') ?? ''
  const decision = form.get('decision')
  const oauth = env.OAUTH_PROVIDER
  if (decision === 'deny') {
    const denied = await oauth.denyConsent(request, handle)
    return new Response(null, { status: 302, headers: denied.headers })
  }
  if (decision !== 'approve') return html('<p>Invalid consent decision.</p>', 400)

  const mode = form.get('mode')
  if (mode !== 'existing' && (mode !== 'new' || !cfg.allowAnonymousBuyers)) {
    return html('<p>Buyer registration is unavailable.</p>', 400)
  }
  // The provider binds this server-side request to the browser and consumes it.
  const approved = await oauth.approveConsent(request, handle, { scope: [] })
  const authRequest = approved.request
  if (authRequest.responseType !== 'code' || authRequest.codeChallengeMethod !== 'S256' || !authRequest.codeChallenge) {
    return html('<p>An authorization code request with S256 PKCE is required.</p>', 400, approved.headers)
  }
  if (mode === 'new') {
    const provisioned = await provisionBuyer({ backendBaseUrl: cfg.backendBaseUrl, consentHandle: handle })
    if (!provisioned) return html('<p>Buyer provisioning failed. Restart the connection.</p>', 502, approved.headers)
    const confirmation = await oauth.beginConsent(authRequest)
    return html(renderProvisionedPage({ serviceName: cfg.serviceName, ...provisioned, handle: confirmation.handle }), 200, confirmation.headers)
  }

  const customerLocalId = (form.get('customerLocalId') ?? '').trim()
  const buyerToken = (form.get('buyerToken') ?? '').trim()
  const short = customerLocalId && buyerToken && customerLocalId !== '.' && customerLocalId !== '..'
    ? await mintShortLivedToken({
        backendBaseUrl: cfg.backendBaseUrl,
        buyerHeader: cfg.buyerHeader,
        customerLocalId,
        buyerToken,
        ttlSeconds: SHORT_TOKEN_TTL_SECONDS,
      })
    : null
  if (!short) return html('<p>Buyer credentials were not accepted. Restart the connection.</p>', 401, approved.headers)
  const props: BuyerProps = {
    customerLocalId,
    buyerToken: short.buyerToken,
    buyerTokenExpiresAt: short.expiresAt,
    backendBaseUrl: cfg.backendBaseUrl,
    mcpPath: cfg.mcpPath,
    buyerHeader: cfg.buyerHeader,
  }
  const { redirectTo } = await oauth.completeAuthorization({
    request: authRequest,
    userId: props.customerLocalId,
    metadata: { via: 'meter-oauth-proxy' },
    scope: authRequest.scope,
    props,
  })
  approved.headers.set('location', redirectTo)
  return new Response(null, { status: 302, headers: approved.headers })
}

const defaultHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const cfg = configFromEnv(env)
    if (url.pathname === '/authorize') {
      try {
        if (request.method === 'GET') return await handleAuthorizeGet(request, env, cfg)
        if (request.method === 'POST') return await handleAuthorizePost(request, env, cfg)
      } catch (error) {
        if (error instanceof AuthorizationError) {
          return html('<p>The authorization request is invalid or expired. Restart the connection.</p>', 400)
        }
        throw error
      }
    }
    if (url.pathname === '/') {
      return html(`<h1>${escapeHtml(cfg.serviceName)} MCP</h1><p>Connect to <code>/mcp</code> from an OAuth MCP client.</p>`)
    }
    return new Response('Not found', { status: 404 })
  },
}

const apiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext & { props: BuyerProps }): Promise<Response> {
    if (new URL(request.url).pathname !== '/mcp') return new Response('Not found', { status: 404 })
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
    const config = configFromEnv(env)
    if (ctx.props.backendBaseUrl !== config.backendBaseUrl || ctx.props.mcpPath !== config.mcpPath ||
        ctx.props.buyerHeader !== config.buyerHeader || (ctx.props.buyerTokenExpiresAt ?? 0) <= Date.now()) {
      return Response.json({ error: 'reconnect_required' }, { status: 401 })
    }
    return proxyMcpRequest(request, { props: ctx.props })
  },
}

let cachedProvider: { resource: string; provider: OAuthProvider<BaseEnv> } | undefined

function providerFor(resource: string): OAuthProvider<BaseEnv> {
  if (cachedProvider?.resource === resource) return cachedProvider.provider
  const provider = new OAuthProvider<BaseEnv>({
    apiRoute: '/mcp',
    apiHandler: apiHandler as never,
    defaultHandler: defaultHandler as never,
    resourceMetadata: { resource },
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/token',
    clientRegistrationEndpoint: '/register',
    accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
    tokenExchangeCallback: async ({ props, env }) => {
      const cfg = configFromEnv(env)
      if (props.backendBaseUrl !== cfg.backendBaseUrl || props.mcpPath !== cfg.mcpPath ||
          props.buyerHeader !== cfg.buyerHeader || !(props.buyerTokenExpiresAt > Date.now())) {
        throw new Error('Buyer grant is expired or its backend changed')
      }
      return refreshBuyerProps({ props })
    },
  })
  cachedProvider = { resource, provider }
  return provider
}

export default {
  async fetch(request: Request, env: BaseEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const resource = publicMcpResource(url, env.PUBLIC_MCP_URL)
    if (!resource) {
      return new Response('Configure the public HTTPS MCP URL for this Worker.', { status: 503 })
    }
    const path = url.pathname.replace(/\/+$/, '')
    if (path === '/register' || path === '/authorize') {
      const key = `${path}:${request.method}:${request.headers.get('cf-connecting-ip') ?? 'unknown'}`
      if (!(await env.OAUTH_RATE_LIMIT.limit({ key })).success) {
        return new Response('Too many requests', { status: 429, headers: { 'retry-after': '60' } })
      }
    }
    return providerFor(resource).fetch(request, env, ctx)
  },
}
