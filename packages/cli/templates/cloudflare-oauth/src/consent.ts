import type { ConsentDescription } from '@cloudflare/workers-oauth-provider'

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// The consent page doubles as the whole buyer-identity flow: Meter MCP buyers
// are account-less prepaid credit holders, so "logging in" is either minting a
// fresh buyer or pasting an existing buyer token.
export function renderConsentPage(input: {
  serviceName: string
  details: ConsentDescription
  handle: string
  allowProvision: boolean
}): string {
  const service = escapeHtml(input.serviceName)
  const client = escapeHtml(input.details.clientName)
  const handle = escapeHtml(input.handle)
  const publisher = input.details.clientDomain
    ? `Verified publisher: ${escapeHtml(input.details.clientDomain)}.`
    : 'The client registered its own display name.'
  const localWarning = input.details.redirectIsLoopback
    ? '<p>Continue only if you started the connection from the app on this computer.</p>'
    : ''
  const newBuyer = input.allowProvision
    ? '<label><input type="radio" name="mode" value="new"> Create a new buyer account with 0 credits</label>'
    : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect to ${service}</title>
<style>
  body { font-family: -apple-system, system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a2e; }
  h1 { font-size: 1.25rem; }
  fieldset { border: 1px solid #d4d4e0; border-radius: 8px; margin: 1rem 0; padding: 1rem; }
  label { display: block; margin: .5rem 0 .25rem; }
  input[type=text], input[type=password] { width: 100%; padding: .5rem; border: 1px solid #c4c4d0; border-radius: 6px; box-sizing: border-box; }
  button { background: #4f46e5; color: #fff; border: 0; border-radius: 8px; padding: .6rem 1.2rem; font-size: 1rem; cursor: pointer; margin-top: 1rem; }
  .error { color: #b00020; }
  .hint { color: #5a5a6e; font-size: .85rem; }
</style>
</head>
<body>
<h1>Connect <strong>${client}</strong> to ${service}</h1>
<p>${publisher} Access is sent to <strong>${escapeHtml(input.details.redirectHost)}</strong>.</p>
${localWarning}
<p>Approval allows this client to run MCP tools using your prepaid credits.</p>
<form method="post" action="/authorize">
  <input type="hidden" name="handle" value="${handle}">
  <fieldset>
    <label><input type="radio" name="mode" value="existing" checked> Use an existing buyer</label>
    ${newBuyer}
    <label for="customerLocalId">Buyer customer id</label>
    <input type="text" id="customerLocalId" name="customerLocalId" autocomplete="off">
    <label for="buyerToken">Buyer token</label>
    <input type="password" id="buyerToken" name="buyerToken" autocomplete="off">
  </fieldset>
  <button type="submit" name="decision" value="approve">Approve connection</button>
  <button type="submit" name="decision" value="deny">Deny</button>
</form>
</body>
</html>`
}

// Shown after minting a fresh buyer so the human can save the id + token. A new
// anonymous buyer is created per connection, so without surfacing these a
// disconnect/reconnect would orphan any prepaid balance with no way to recover
// it. Completion re-submits through the validated existing-buyer path.
export function renderProvisionedPage(input: {
  serviceName: string
  customerLocalId: string
  buyerToken: string
  handle: string
}): string {
  const service = escapeHtml(input.serviceName)
  const customerLocalId = escapeHtml(input.customerLocalId)
  const buyerToken = escapeHtml(input.buyerToken)
  const handle = escapeHtml(input.handle)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Save your ${service} buyer credentials</title>
<style>
  body { font-family: -apple-system, system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a2e; }
  h1 { font-size: 1.25rem; }
  code { display: block; background: #f2f2f7; border-radius: 6px; padding: .5rem; margin: .25rem 0 1rem; word-break: break-all; }
  .warn { color: #b00020; font-weight: 600; }
  button { background: #4f46e5; color: #fff; border: 0; border-radius: 8px; padding: .6rem 1.2rem; font-size: 1rem; cursor: pointer; }
</style>
</head>
<body>
<h1>Save these before continuing</h1>
<p class="warn">This is the only time the token is shown. Store both to top up credits or reconnect this buyer later — a new connection creates a new buyer and cannot see this balance.</p>
<p>Buyer customer id</p>
<code>${customerLocalId}</code>
<p>Buyer token</p>
<code>${buyerToken}</code>
<form method="post" action="/authorize">
  <input type="hidden" name="handle" value="${handle}">
  <input type="hidden" name="mode" value="existing">
  <input type="hidden" name="customerLocalId" value="${customerLocalId}">
  <label>Enter the buyer token to complete the connection <input type="password" name="buyerToken" autocomplete="off"></label>
  <button type="submit" name="decision" value="approve">Complete connection</button>
  <button type="submit" name="decision" value="deny">Deny</button>
</form>
</body>
</html>`
}
