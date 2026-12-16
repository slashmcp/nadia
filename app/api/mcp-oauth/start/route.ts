import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { SecretsNotConfiguredError, SecretsWriteError, saveMcpOAuthPending } from '@/lib/secrets'
import {
  OAuthDiscoveryError,
  OAuthPreregistrationError,
  buildAuthorizeUrl,
  chooseOAuthScope,
  createOAuthState,
  createPkcePair,
  discoverMcpOAuth,
  getOrRegisterClient,
} from '@/lib/mcp-oauth'
import { MCP_PICKS } from '@/lib/mcp-picks'

export const runtime = 'nodejs'

/**
 * Begin an MCP OAuth sign-in (Settings' Connect button). Runs
 * discovery + dynamic client registration for the server, parks the
 * flow's PKCE verifier in the person's encrypted store bound to a
 * single-use state value, and answers with the provider's authorize
 * URL — the panel navigates the browser there, the person approves
 * on the provider's own page, and the provider redirects back to
 * /api/mcp-oauth/callback. Nothing about the flow touches chat: a
 * sign-in is never something Nadia asks for conversationally.
 */
export async function POST(request: Request) {
  const session = await auth()
  const email = session?.user?.email
  if (!email) return NextResponse.json({ error: 'Sign in to connect a server.' }, { status: 401 })

  let payload: unknown
  try { payload = await request.json() } catch { return NextResponse.json({ error: 'Please send a valid request.' }, { status: 400 }) }
  const fields = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  const url = typeof fields.url === 'string' ? fields.url.trim() : ''
  if (!url || url.length > 500) return NextResponse.json({ error: 'Each MCP server needs a URL.' }, { status: 400 })
  let parsed: URL
  try { parsed = new URL(url) } catch { return NextResponse.json({ error: 'That server URL is not valid.' }, { status: 400 }) }
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    return NextResponse.json({ error: 'MCP server URLs must be https (http is allowed only for localhost).' }, { status: 400 })
  }
  const normalized = parsed.toString()
  const pick = MCP_PICKS.find((candidate) => candidate.kind === 'remote' && candidate.url === normalized)
  const name = (typeof fields.name === 'string' && fields.name.trim() ? fields.name.trim() : pick?.name ?? 'MCP server').slice(0, 40)

  const origin = new URL(request.url).origin
  const redirectUri = `${origin}/api/mcp-oauth/callback`

  let discovery
  let registration
  try {
    discovery = await discoverMcpOAuth(normalized)
    registration = await getOrRegisterClient(normalized, discovery, redirectUri)
  } catch (reason) {
    if (reason instanceof OAuthPreregistrationError) {
      return NextResponse.json({ error: reason.message, code: 'preregistration_required' }, { status: 422 })
    }
    if (reason instanceof OAuthDiscoveryError) {
      return NextResponse.json({ error: reason.message }, { status: 502 })
    }
    console.error(`[mcp-oauth] discovery/registration failed for ${name}: ${reason instanceof Error ? reason.message : String(reason)}`)
    return NextResponse.json({ error: 'Could not start that sign-in — try again.' }, { status: 502 })
  }

  const state = createOAuthState()
  const { verifier, challenge } = createPkcePair()
  const scope = chooseOAuthScope(discovery)
  try {
    await saveMcpOAuthPending(email, state, {
      verifier,
      serverUrl: normalized,
      serverName: name,
      clientId: registration.clientId,
      clientSecret: registration.clientSecret,
      tokenAuthMethod: registration.tokenAuthMethod,
      tokenEndpoint: discovery.tokenEndpoint,
      scope,
      redirectUri,
      createdAt: new Date().toISOString(),
    })
  } catch (reason) {
    if (reason instanceof SecretsNotConfiguredError) {
      return NextResponse.json({ error: 'Key storage is not set up yet.' }, { status: 503 })
    }
    if (reason instanceof SecretsWriteError) {
      return NextResponse.json({ error: 'Could not start that sign-in — try again.' }, { status: 502 })
    }
    throw reason
  }

  const authorizeUrl = buildAuthorizeUrl({
    discovery,
    registration,
    redirectUri,
    state,
    challenge,
    scope,
    resource: discovery.resource,
  })
  return NextResponse.json({ authorizeUrl }, { headers: { 'Cache-Control': 'no-store' } })
}
