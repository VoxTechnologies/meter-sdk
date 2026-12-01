import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mintShortLivedToken, provisionBuyer, type BuyerProps } from './backend'
import { renderConsentPage, renderProvisionedPage } from './consent'
import { proxyMcpRequest } from './mcp'
import { refreshBuyerProps } from './refresh'
import { publicMcpResource } from './config'

const props: BuyerProps = {
  customerLocalId: 'buyer-1',
  buyerToken: 'tok',
  buyerTokenExpiresAt: Date.now() + 600_000,
  backendBaseUrl: 'https://svc.test',
  mcpPath: '/api/mcp/fto',
  buyerHeader: 'x-svc-buyer-token',
}

function stubFetch(respond: () => Response) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init })
    return respond()
  }
  return { fetchImpl, calls }
}

test('provisioning uses a consistent customer and idempotency key for one consent', async () => {
  const { fetchImpl, calls } = stubFetch(() => Response.json({ buyerToken: 'fresh' }, { status: 201 }))
  const input = { backendBaseUrl: 'https://svc.test', consentHandle: 'approval', fetchImpl }
  const first = await provisionBuyer(input)
  assert.match(first?.customerLocalId ?? '', /^oauth-/)
  assert.deepEqual(await provisionBuyer(input), first)
  assert.equal(calls[0].url, 'https://svc.test/api/meter/customers')
  assert.equal(new Headers(calls[0].init?.headers).get('idempotency-key'), first?.customerLocalId)
})

test('token exchange sends the buyer credential with redirects disabled and requires a reported expiry', async () => {
  const { fetchImpl, calls } = stubFetch(() => Response.json({ buyerToken: 'short', expiresIn: 3600 }))
  const input = { ...props, buyerToken: 'long', ttlSeconds: 3600 }
  const result = await mintShortLivedToken({ ...input, fetchImpl })
  assert.equal(result?.buyerToken, 'short')
  assert.equal(calls[0].url, 'https://svc.test/api/meter/customers/buyer-1/token')
  assert.equal(new Headers(calls[0].init?.headers).get('x-svc-buyer-token'), 'long')
  assert.equal(calls[0].init?.redirect, 'manual')
  for (const expiresIn of [undefined, 3601]) {
    assert.equal(await mintShortLivedToken({
      ...input,
      fetchImpl: async () => Response.json({ buyerToken: 'short', expiresIn }),
    }), null)
  }
})

test('refresh rotates buyer props and caps the OAuth expiry', async () => {
  const { fetchImpl } = stubFetch(() => Response.json({ buyerToken: 'fresh', expiresIn: 3600 }))
  const result = await refreshBuyerProps({ props, fetchImpl })
  assert.equal(result.newProps?.buyerToken, 'fresh')
  assert.equal(result.newProps?.backendBaseUrl, props.backendBaseUrl)
  assert.equal(result.accessTokenTTL, 1800)
})

test('an upstream refresh error never extends the retained buyer lifetime', async () => {
  const fetchImpl = async () => { throw new TypeError('network error') }
  const result = await refreshBuyerProps({ props, fetchImpl })
  assert.equal(result.newProps, undefined)
  assert.ok(result.accessTokenTTL <= 600)
  await assert.rejects(refreshBuyerProps({ props: { ...props, buyerTokenExpiresAt: 0 }, fetchImpl }))
})

test('MCP forwards the grant-bound buyer identity and leaves the response stream intact', async () => {
  const { fetchImpl, calls } = stubFetch(() => new Response('data: {"id":2}\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  }))
  const request = new Request('https://worker.test/mcp', { method: 'POST', body: '{}' })
  const result = await proxyMcpRequest(request, { props, fetchImpl })
  const headers = new Headers(calls[0].init?.headers)
  assert.equal(calls[0].url, 'https://svc.test/api/mcp/fto')
  assert.equal(headers.get('x-meter-customer-id'), 'buyer-1')
  assert.equal(headers.get('x-svc-buyer-token'), 'tok')
  assert.equal(calls[0].init?.redirect, 'manual')
  assert.equal(result.headers.get('content-type'), 'text/event-stream')
  assert.equal(await result.text(), 'data: {"id":2}\n\n')
})

test('MCP reports a configured backend redirect as a gateway failure', async () => {
  const { fetchImpl, calls } = stubFetch(() => Response.redirect('https://example.test/mcp', 307))
  const request = new Request('https://worker.test/mcp', { method: 'POST', body: '{}' })
  const result = await proxyMcpRequest(request, { props, fetchImpl })
  assert.equal(result.status, 502)
  assert.equal(calls.length, 1)
})

test('consent identifies the destination, escapes client text, and allows denial', () => {
  const html = renderConsentPage({
    serviceName: 'Demo',
    details: {
      clientId: 'client', clientName: '<x>', redirectUri: 'https://client.example/callback',
      redirectHost: 'client.example', redirectIsLoopback: false, scope: [],
    },
    handle: 'browser-bound-handle',
    allowProvision: false,
  })
  assert.match(html, /client\.example/)
  assert.match(html, /name="handle"/)
  assert.match(html, /value="deny"/)
  assert.doesNotMatch(html, /<x>|value="new"/)
})

test('the credential recovery form asks the user to re-enter the token', () => {
  const html = renderProvisionedPage({
    serviceName: 'Demo', customerLocalId: 'oauth-abc', buyerToken: 'tok-xyz', handle: 'confirmation',
  })
  assert.ok(html.includes('<code>tok-xyz</code>'))
  assert.ok(html.includes('type="password" name="buyerToken"'))
  assert.ok(!html.includes('value="tok-xyz"'))
})

test('the Worker requires a configured canonical resource outside loopback', () => {
  const configured = 'https://worker.test/mcp'
  const incoming = new URL('https://worker.test/.well-known/oauth-protected-resource/mcp')
  assert.equal(publicMcpResource(incoming, configured), configured)
  assert.equal(publicMcpResource(incoming), undefined)
  assert.equal(publicMcpResource(new URL('https://other.test/mcp'), configured), undefined)
  assert.equal(publicMcpResource(new URL('http://127.0.0.1:8787/authorize')), 'http://127.0.0.1:8787/mcp')
})
