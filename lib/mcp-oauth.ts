import { createHash, randomBytes } from 'node:crypto'
import { get, put } from '@vercel/blob'
import {
  decryptSecretText,
  encryptSecretText,
  mcpServerSlot,
  type McpOAuthPending,
  type McpOAuthTokenAuthMethod,
  type McpOAuthTokens,
  type StoredKey,
} from '@/lib/secrets'

/**
 * The MCP OAuth client: OAuth 2.1 + PKCE (S256) with dynamic client
 * registration, per the MCP authorization spec. Nadia is a public
 * client — she registers herself with each provider that offers
 * registration (RFC 7591), parks the flow's verifier in the person's
 * encrypted secrets store (lib/secrets.ts), and lands the minted
 * tokens there too. This module owns the wire protocol only:
 * discovery (RFC 9728 + RFC 8414), registration, the authorize URL,
 * and the token endpoint calls (code exchange + refresh). Routes
 * (app/api/mcp-oauth/*) own the HTTP surface; the chat route owns
 * refresh-on-expiry/401.
 *
 * Providers that offer no registration endpoint (Slack, Asana —
 * probed Dec 15, 2026) require a pre-registered app of our own;
 * discovery reports that honestly (OAuthPreregistrationError) and
 * Settings says so, rather than faking a connect that cannot work.
 */

export interface McpOAuthDiscovery {
  /** The protected resource identifier (the MCP server URL as the provider names it). */
  resource: string
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  /** Null when the provider offers no dynamic registration — a pre-registered client is required. */
  registrationEndpoint: string | null
  /** Scopes the resource advertises (from the protected-resource metadata, falling back to the AS metadata). */
  scopesSupported: string[]
  codeChallengeMethodsSupported: string[]
  tokenAuthMethodsSupported: string[]
}

export interface McpOAuthClientRegistration {
  clientId: string
  clientSecret: string | null
  tokenAuthMethod: McpOAuthTokenAuthMethod
}

/** Discovery could not produce a usable authorization server for this MCP server. */
export class OAuthDiscoveryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OAuthDiscoveryError'
  }
}

/** The provider offers no dynamic client registration — a pre-registered app is required before any sign-in can work. */
export class OAuthPreregistrationError extends Error {
  constructor() {
    super('This service does not offer automatic sign-in registration — it needs an app registered with the service first, so it cannot connect through Nadia yet.')
    this.name = 'OAuthPreregistrationError'
  }
}

/** A token endpoint call failed. Carries the provider's OAuth error code when it sent one — never any token material. */
export class OAuthTokenError extends Error {
  status: number
  oauthError: string | null
  constructor(status: number, oauthError: string | null) {
    super(`token endpoint answered ${status}${oauthError ? ` (${oauthError})` : ''}`)
    this.name = 'OAuthTokenError'
    this.status = status
    this.oauthError = oauthError
  }
}

const FETCH_TIMEOUT_MS = 10000

async function fetchJson(url: string): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: 'no-store',
    })
    if (!response.ok) return null
    const data: unknown = await response.json()
    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
}

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

/**
 * Discover a MCP server's authorization server: the protected-
 * resource metadata (RFC 9728, path-inserted then bare) names the
 * authorization server(s); the first one's metadata (RFC 8414, with
 * the OpenID Connect discovery document as fallback) names the
 * endpoints. Throws OAuthDiscoveryError when either step comes up
 * empty — the caller reports that plainly instead of guessing.
 */
export async function discoverMcpOAuth(serverUrl: string): Promise<McpOAuthDiscovery> {
  let resource: URL
  try {
    resource = new URL(serverUrl)
  } catch {
    throw new OAuthDiscoveryError('That server URL is not valid.')
  }
  const path = resource.pathname.replace(/\/+$/, '')
  const prmCandidates = unique([
    `${resource.origin}/.well-known/oauth-protected-resource${path}`,
    `${resource.origin}/.well-known/oauth-protected-resource`,
  ])
  let prm: Record<string, unknown> | null = null
  for (const candidate of prmCandidates) {
    const data = await fetchJson(candidate)
    if (data && stringList(data.authorization_servers).length) { prm = data; break }
  }
  if (!prm) {
    throw new OAuthDiscoveryError('This server does not publish sign-in discovery information, so Nadia cannot start a sign-in with it.')
  }
  const issuer = stringList(prm.authorization_servers)[0].replace(/\/+$/, '')
  let issuerUrl: URL
  try {
    issuerUrl = new URL(issuer)
  } catch {
    throw new OAuthDiscoveryError('This server named an authorization server Nadia cannot use.')
  }
  const issuerPath = issuerUrl.pathname.replace(/\/+$/, '')
  const asCandidates = unique([
    `${issuerUrl.origin}/.well-known/oauth-authorization-server${issuerPath}`,
    `${issuerUrl.origin}/.well-known/openid-configuration${issuerPath}`,
    `${issuer}/.well-known/openid-configuration`,
    `${issuerUrl.origin}/.well-known/openid-configuration`,
  ])
  let asMeta: Record<string, unknown> | null = null
  for (const candidate of asCandidates) {
    const data = await fetchJson(candidate)
    if (data && typeof data.authorization_endpoint === 'string' && typeof data.token_endpoint === 'string') { asMeta = data; break }
  }
  if (!asMeta) {
    throw new OAuthDiscoveryError('The sign-in service for this server did not answer its discovery document.')
  }
  const prmScopes = stringList(prm.scopes_supported)
  return {
    resource: typeof prm.resource === 'string' && prm.resource ? prm.resource : serverUrl,
    issuer,
    authorizationEndpoint: asMeta.authorization_endpoint as string,
    tokenEndpoint: asMeta.token_endpoint as string,
    registrationEndpoint: typeof asMeta.registration_endpoint === 'string' && asMeta.registration_endpoint ? asMeta.registration_endpoint : null,
    scopesSupported: prmScopes.length ? prmScopes : stringList(asMeta.scopes_supported),
    codeChallengeMethodsSupported: stringList(asMeta.code_challenge_methods_supported),
    tokenAuthMethodsSupported: stringList(asMeta.token_endpoint_auth_methods_supported),
  }
}

// ---------------------------------------------------------------------------
// Dynamic client registration (RFC 7591). A registration belongs to
// the SERVER, not to any person: one Nadia client per provider,
// reused by every visitor's sign-in. Cached in process memory and
// persisted encrypted (a registration can carry a client secret) in
// a small Blob file per server, so cold instances reuse it instead
// of registering again.
// ---------------------------------------------------------------------------

const registrationCache = new Map<string, McpOAuthClientRegistration>()

function registrationPath(serverUrl: string): string {
  return `mcp-oauth/clients/${mcpServerSlot(serverUrl)}.json`
}

function parseRegistration(raw: string | null): McpOAuthClientRegistration | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<McpOAuthClientRegistration>
    if (!value || typeof value.clientId !== 'string' || !value.clientId) return null
    return {
      clientId: value.clientId,
      clientSecret: typeof value.clientSecret === 'string' && value.clientSecret ? value.clientSecret : null,
      tokenAuthMethod: value.tokenAuthMethod === 'client_secret_post' || value.tokenAuthMethod === 'client_secret_basic' ? value.tokenAuthMethod : 'none',
    }
  } catch {
    return null
  }
}

async function readPersistedRegistration(serverUrl: string): Promise<McpOAuthClientRegistration | null> {
  if (!process.env.BLOB_READ_WRITE_TOKEN?.trim()) return null
  try {
    const result = await get(registrationPath(serverUrl), { access: 'private' })
    if (!result || result.statusCode !== 200 || !result.stream) return null
    const stored = JSON.parse(await new Response(result.stream).text()) as StoredKey
    return parseRegistration(decryptSecretText(stored))
  } catch {
    return null
  }
}

async function persistRegistration(serverUrl: string, registration: McpOAuthClientRegistration): Promise<void> {
  const stored = encryptSecretText(JSON.stringify(registration))
  if (!stored || !process.env.BLOB_READ_WRITE_TOKEN?.trim()) return
  try {
    await put(registrationPath(serverUrl), JSON.stringify(stored), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    })
  } catch {
    // Persistence is a cache, not the flow: the in-process copy still
    // serves this instance, and a cold instance simply registers anew.
  }
}

function chooseTokenAuthMethod(discovery: McpOAuthDiscovery): McpOAuthTokenAuthMethod {
  const methods = discovery.tokenAuthMethodsSupported
  if (!methods.length || methods.includes('none')) return 'none'
  if (methods.includes('client_secret_post')) return 'client_secret_post'
  return 'client_secret_basic'
}

/**
 * The Nadia client registration for one server: memory cache, then
 * the persisted copy, then a fresh dynamic registration. Throws
 * OAuthPreregistrationError when the provider offers no registration
 * endpoint, and OAuthDiscoveryError when registration itself fails.
 */
export async function getOrRegisterClient(
  serverUrl: string,
  discovery: McpOAuthDiscovery,
  redirectUri: string,
): Promise<McpOAuthClientRegistration> {
  const slot = mcpServerSlot(serverUrl)
  const cached = registrationCache.get(slot)
  if (cached) return cached
  const persisted = await readPersistedRegistration(serverUrl)
  if (persisted) {
    registrationCache.set(slot, persisted)
    return persisted
  }
  if (!discovery.registrationEndpoint) throw new OAuthPreregistrationError()
  const tokenAuthMethod = chooseTokenAuthMethod(discovery)
  let response: Response
  try {
    response = await fetch(discovery.registrationEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'Nadia',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: tokenAuthMethod,
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: 'no-store',
    })
  } catch {
    throw new OAuthDiscoveryError('The sign-in service did not answer client registration.')
  }
  const data = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok || !data || typeof data.client_id !== 'string' || !data.client_id) {
    throw new OAuthDiscoveryError('The sign-in service refused client registration.')
  }
  const registration: McpOAuthClientRegistration = {
    clientId: data.client_id,
    clientSecret: typeof data.client_secret === 'string' && data.client_secret ? data.client_secret : null,
    tokenAuthMethod,
  }
  if (tokenAuthMethod !== 'none' && !registration.clientSecret) {
    throw new OAuthDiscoveryError('The sign-in service registered Nadia without the client secret it requires.')
  }
  registrationCache.set(slot, registration)
  await persistRegistration(serverUrl, registration)
  return registration
}

// ---------------------------------------------------------------------------
// PKCE + authorize URL.
// ---------------------------------------------------------------------------

function base64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** The flow's state value: random, single-use, bound server-side to (person, server) by the pending record it keys. */
export function createOAuthState(): string {
  return base64Url(randomBytes(32))
}

/** A PKCE pair: the verifier stays in the person's encrypted store; only its S256 challenge travels. */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(32))
  const challenge = base64Url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

/**
 * The scope to request: the resource's advertised set (that is what
 * the provider says this server accepts), capped so a pathological
 * metadata document cannot produce an absurd authorize URL.
 */
export function chooseOAuthScope(discovery: McpOAuthDiscovery): string | null {
  const scopes = discovery.scopesSupported.slice(0, 64)
  return scopes.length ? scopes.join(' ') : null
}

export function buildAuthorizeUrl(args: {
  discovery: McpOAuthDiscovery
  registration: McpOAuthClientRegistration
  redirectUri: string
  state: string
  challenge: string
  scope: string | null
  resource: string
}): string {
  const url = new URL(args.discovery.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', args.registration.clientId)
  url.searchParams.set('redirect_uri', args.redirectUri)
  url.searchParams.set('state', args.state)
  url.searchParams.set('code_challenge', args.challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (args.scope) url.searchParams.set('scope', args.scope)
  // RFC 8707: name the resource the token is for — the MCP spec
  // asks clients to send it, bound to the server being connected.
  if (args.resource) url.searchParams.set('resource', args.resource)
  return url.toString()
}

// ---------------------------------------------------------------------------
// Token endpoint: code exchange + refresh.
// ---------------------------------------------------------------------------

async function postTokenRequest(
  tokenEndpoint: string,
  params: URLSearchParams,
  client: { clientId: string; clientSecret: string | null; tokenAuthMethod: McpOAuthTokenAuthMethod },
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  }
  params.set('client_id', client.clientId)
  if (client.tokenAuthMethod === 'client_secret_basic' && client.clientSecret) {
    headers.authorization = `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64')}`
  } else if (client.tokenAuthMethod === 'client_secret_post' && client.clientSecret) {
    params.set('client_secret', client.clientSecret)
  }
  let response: Response
  try {
    response = await fetch(tokenEndpoint, {
      method: 'POST',
      headers,
      body: params.toString(),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: 'no-store',
    })
  } catch {
    throw new OAuthTokenError(0, null)
  }
  const data = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok || !data) {
    throw new OAuthTokenError(response.status, typeof data?.error === 'string' ? data.error : null)
  }
  return data
}

/**
 * A display label for the connected account, from the id_token the
 * token response carried (if any). The token arrived over TLS from
 * the token endpoint itself; the claim is used ONLY as a display
 * label in Settings, never as identity proof.
 */
function accountLabelFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null
  const parts = idToken.split('.')
  if (parts.length !== 3) return null
  try {
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as Record<string, unknown>
    for (const field of ['email', 'name', 'preferred_username']) {
      const value = payload[field]
      if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 120)
    }
    return null
  } catch {
    return null
  }
}

function tokensFromResponse(
  data: Record<string, unknown>,
  base: { tokenEndpoint: string; clientId: string; clientSecret: string | null; tokenAuthMethod: McpOAuthTokenAuthMethod },
  previous?: McpOAuthTokens,
): McpOAuthTokens {
  if (typeof data.access_token !== 'string' || !data.access_token) {
    throw new OAuthTokenError(200, 'invalid_token_response')
  }
  const expiresIn = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) && data.expires_in > 0
    ? data.expires_in
    : null
  return {
    accessToken: data.access_token,
    // A refresh response may omit the refresh token — the old one
    // stays valid and is kept.
    refreshToken: typeof data.refresh_token === 'string' && data.refresh_token
      ? data.refresh_token
      : previous?.refreshToken ?? null,
    expiresAt: expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : previous?.expiresAt ?? null,
    tokenType: typeof data.token_type === 'string' && data.token_type ? data.token_type : 'Bearer',
    scope: typeof data.scope === 'string' && data.scope ? data.scope : previous?.scope ?? null,
    tokenEndpoint: base.tokenEndpoint,
    clientId: base.clientId,
    clientSecret: base.clientSecret,
    tokenAuthMethod: base.tokenAuthMethod,
    accountLabel: accountLabelFromIdToken(data.id_token) ?? previous?.accountLabel ?? null,
    status: 'connected',
    connectedAt: previous?.connectedAt ?? new Date().toISOString(),
  }
}

/** Exchange an authorization code (+ the pending flow's PKCE verifier) for the token record to store. */
export async function exchangeAuthorizationCode(pending: McpOAuthPending, code: string): Promise<McpOAuthTokens> {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
  })
  const data = await postTokenRequest(pending.tokenEndpoint, params, pending)
  return tokensFromResponse(data, pending)
}

/**
 * Refresh one stored connection. Throws OAuthTokenError on any
 * failure — the caller decides the consequence (chat marks the
 * connection needs-reconnect and logs loudly; it never retries in a
 * loop).
 */
export async function refreshOAuthTokens(record: McpOAuthTokens): Promise<McpOAuthTokens> {
  if (!record.refreshToken) throw new OAuthTokenError(400, 'no_refresh_token')
  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: record.refreshToken,
  })
  if (record.scope) params.set('scope', record.scope)
  const data = await postTokenRequest(record.tokenEndpoint, params, record)
  return tokensFromResponse(data, record, record)
}
