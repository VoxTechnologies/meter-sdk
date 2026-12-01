import { mintShortLivedToken, type BuyerProps } from './backend'

// The OAuth grant stores a short-lived buyer token; on every OAuth token
// exchange we re-mint it. Revoking the grant stops the re-mint, so spend stops
// within one TTL. Keep the buyer TTL longer than the access-token TTL so a
// refresh always lands while the current token is still valid.
export const SHORT_TOKEN_TTL_SECONDS = 3600
export const ACCESS_TOKEN_TTL_SECONDS = SHORT_TOKEN_TTL_SECONDS / 2

// Re-mints purely from the props the OAuth library hands us — no `env`, no
// module global — so this works on any isolate, including a cold one whose
// first request is the token refresh.
export async function refreshBuyerProps(input: {
  props: BuyerProps
  fetchImpl?: typeof fetch
}): Promise<{ newProps?: BuyerProps; accessTokenTTL: number }> {
  const fresh = await mintShortLivedToken({
    backendBaseUrl: input.props.backendBaseUrl,
    buyerHeader: input.props.buyerHeader,
    customerLocalId: input.props.customerLocalId,
    buyerToken: input.props.buyerToken,
    ttlSeconds: SHORT_TOKEN_TTL_SECONDS,
    fetchImpl: input.fetchImpl,
  }).catch(() => null)
  const expiresAt = fresh?.expiresAt ?? input.props.buyerTokenExpiresAt ?? 0
  const accessTokenTTL = Math.min(ACCESS_TOKEN_TTL_SECONDS, Math.floor((expiresAt - Date.now()) / 1000))
  if (accessTokenTTL < 60) throw new Error('Buyer token cannot be refreshed')
  if (!fresh) return { accessTokenTTL }
  return {
    newProps: { ...input.props, buyerToken: fresh.buyerToken, buyerTokenExpiresAt: fresh.expiresAt },
    accessTokenTTL,
  }
}
