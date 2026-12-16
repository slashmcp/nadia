import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { ensurePersonHome, getPersonHome, savePersonProfile } from '@/lib/people'
import { takeMcpOAuthPending, saveMcpOAuth } from '@/lib/secrets'
import { OAuthTokenError, exchangeAuthorizationCode } from '@/lib/mcp-oauth'
import type { PersonProfile } from '@/lib/person'

export const runtime = 'nodejs'

const MAX_SERVERS = 16

/**
 * The OAuth callback: the provider redirects the person's browser
 * here after they approve (or decline) the sign-in. The state value
 * is taken against the pending flow parked by /api/mcp-oauth/start —
 * single-use, short-lived, bound to this signed-in person — and the
 * code is exchanged with its PKCE verifier. The tokens land in the
 * encrypted secrets store FIRST; only then does the profile gain the
 * connection's masked ref, the same write order the key fields use.
 * Every outcome lands back on the stage with Settings open and a
 * plain note about what happened.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const origin = url.origin
  const land = (result: string, server?: string) => {
    const target = new URL('/', origin)
    target.searchParams.set('settings', '1')
    target.searchParams.set('mcpOAuth', result)
    if (server) target.searchParams.set('server', server)
    return NextResponse.redirect(target)
  }

  const session = await auth()
  const email = session?.user?.email
  if (!email) return NextResponse.redirect(new URL('/', origin))

  const providerError = url.searchParams.get('error')
  if (providerError) {
    // The person declined, or the provider refused — either way no
    // connection was made. The error code is the provider's own
    // vocabulary, safe to log; nothing else about the attempt is.
    console.error(`[mcp-oauth] provider returned an error at the callback: ${providerError}`)
    return land(providerError === 'access_denied' ? 'denied' : 'failed')
  }
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  if (!code || !state) return land('failed')

  const pending = await takeMcpOAuthPending(email, state)
  if (!pending) return land('expired')

  let tokens
  try {
    tokens = await exchangeAuthorizationCode(pending, code)
  } catch (reason) {
    const detail = reason instanceof OAuthTokenError ? `status ${reason.status}${reason.oauthError ? `, error ${reason.oauthError}` : ''}` : 'unreachable'
    console.error(`[mcp-oauth] code exchange failed for ${pending.serverName}: ${detail}`)
    return land('failed', pending.serverName)
  }

  try {
    await saveMcpOAuth(email, pending.serverUrl, tokens)
  } catch {
    console.error(`[mcp-oauth] token save failed for ${pending.serverName}`)
    return land('failed', pending.serverName)
  }

  // Upsert the server entry with its masked ref — the ref is derived
  // from the stored tokens (the refresh token's last 4 when there is
  // one: it survives access-token refreshes, so the ref stays stable
  // for the life of the connection), never from anything the client
  // sent.
  await ensurePersonHome(email)
  const profile: PersonProfile = await getPersonHome(email)
  const oauthRef = `set:${(tokens.refreshToken ?? tokens.accessToken).slice(-4)}`
  const existing = profile.mcpServers.find((server) => server.url === pending.serverUrl)
  if (existing) {
    existing.oauthRef = oauthRef
    existing.oauthAccount = tokens.accountLabel
    existing.oauthNeedsReconnect = false
  } else {
    if (profile.mcpServers.length >= MAX_SERVERS) return land('failed', pending.serverName)
    profile.mcpServers.push({
      name: pending.serverName,
      url: pending.serverUrl,
      addedAt: new Date().toISOString(),
      tokenRef: null,
      oauthRef,
      oauthAccount: tokens.accountLabel,
      oauthNeedsReconnect: false,
    })
  }
  profile.mcpTools = profile.mcpServers.map((server) => server.name)
  await savePersonProfile(email, profile)
  console.log(`[mcp-oauth] connected ${pending.serverName} for a signed-in person`)
  return land('connected', pending.serverName)
}
