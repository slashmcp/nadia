import {
  clearMcpOAuth,
  getMcpOAuth,
  markMcpOAuthNeedsReconnect,
  saveMcpOAuth,
  saveMcpOAuthPending,
  takeMcpOAuthPending,
  type McpOAuthTokens,
} from '@/lib/secrets'
import {
  OAuthTokenError,
  createOAuthState,
  createPkcePair,
  discoverMcpOAuth,
  exchangeAuthorizationCode,
  refreshOAuthTokens,
} from '@/lib/mcp-oauth'

/**
 * The house calendar (lib/house-calendar.ts) — WILL'S Google Calendar,
 * connected once by Will as the business owner, so Nadia the
 * receptionist can check his availability and book appointments into
 * it. Visitors never connect anything and never sign in to Google:
 * the booking is a business function, not a BYOK function.
 *
 * The server is Google's own remote Calendar MCP
 * (https://calendarmcp.googleapis.com/mcp/v1, Streamable HTTP). It
 * speaks plain OAuth 2.0 against accounts.google.com, but Google
 * offers NO dynamic client registration, so the generic connect flow
 * (lib/mcp-oauth.ts + Settings' Connect button) cannot register with
 * it — the same wall as Slack/Asana. The difference: here the client
 * is OURS, pre-registered once in Google Cloud and carried in the
 * environment (GOOGLE_CALENDAR_CLIENT_ID / _CLIENT_SECRET). With a
 * client in hand, everything else reuses the shipped machinery
 * unchanged: the pending-flow store, the code exchange, the
 * encrypted token record, refresh, and needs-reconnect marking all
 * come from lib/secrets.ts / lib/mcp-oauth.ts. The tokens live under
 * a house pseudo-identity, so no visitor's data is involved.
 *
 * The endpoint is overridable (GOOGLE_CALENDAR_MCP_URL) so the whole
 * path can be exercised against a local stand-in in verification.
 */

export const HOUSE_CALENDAR_NAME = "Will's Calendar"

/** Slug the calendar tools are exposed under: will_calendar__create_event etc. */
export const HOUSE_CALENDAR_SLUG = 'will-calendar'

/**
 * Pseudo-identity owning the house connection in the secrets store.
 * Not a login — nobody can sign in as it; it only namespaces the
 * encrypted token record (the store keys files by a hash of it, like
 * any other email key).
 */
export const HOUSE_OWNER_EMAIL = 'house@automationalien.internal'

const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const CALENDAR_SCOPES =
  'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly openid email'

export function houseCalendarUrl(): string {
  return process.env.GOOGLE_CALENDAR_MCP_URL?.trim() || 'https://calendarmcp.googleapis.com/mcp/v1'
}

export function houseCalendarConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim() && process.env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim())
}

/** The business-owner gate: only these signed-in emails may connect or disconnect the house calendar. */
export function ownerEmails(): string[] {
  return (process.env.NADIA_OWNER_EMAILS ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean)
}

export function isOwnerEmail(email: string | null | undefined): boolean {
  if (!email) return false
  return ownerEmails().includes(email.trim().toLowerCase())
}

export interface HouseCalendarStatus {
  configured: boolean
  connected: boolean
  needsReconnect: boolean
  accountLabel: string | null
}

export async function houseCalendarStatus(): Promise<HouseCalendarStatus> {
  const record = await getMcpOAuth(HOUSE_OWNER_EMAIL, houseCalendarUrl())
  return {
    configured: houseCalendarConfigured(),
    connected: record?.status === 'connected',
    needsReconnect: record?.status === 'needs-reconnect',
    accountLabel: record?.accountLabel ?? null,
  }
}

/**
 * Start the owner connect: park the PKCE verifier + the pre-
 * registered client in the pending store and build Google's
 * authorize URL. Google-specific bits the generic flow does not
 * send: access_type=offline + prompt=consent (without them Google
 * issues no refresh token), and no RFC 8707 resource parameter.
 */
export async function startHouseCalendarConnect(
  redirectUri: string,
): Promise<{ authorizeUrl: string } | { error: string }> {
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim()
  const clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim()
  if (!clientId || !clientSecret) {
    return {
      error:
        'The business calendar is not set up on the server yet — the Google Calendar client (GOOGLE_CALENDAR_CLIENT_ID / GOOGLE_CALENDAR_CLIENT_SECRET) is missing.',
    }
  }
  const url = houseCalendarUrl()
  let tokenEndpoint: string
  try {
    tokenEndpoint = (await discoverMcpOAuth(url)).tokenEndpoint
  } catch {
    return { error: 'Google’s sign-in service did not answer — try again in a moment.' }
  }
  const state = createOAuthState()
  const { verifier, challenge } = createPkcePair()
  await saveMcpOAuthPending(HOUSE_OWNER_EMAIL, state, {
    verifier,
    serverUrl: url,
    serverName: HOUSE_CALENDAR_NAME,
    clientId,
    clientSecret,
    tokenAuthMethod: 'client_secret_post',
    tokenEndpoint,
    scope: CALENDAR_SCOPES,
    redirectUri,
    createdAt: new Date().toISOString(),
  })
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: CALENDAR_SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    access_type: 'offline',
    prompt: 'consent',
  })
  return { authorizeUrl: `${GOOGLE_AUTHORIZE_URL}?${params.toString()}` }
}

/** Finish the owner connect at the callback: exchange the code, store the tokens. */
export async function finishHouseCalendarConnect(
  state: string,
  code: string,
): Promise<{ ok: true } | { ok: false; reason: 'expired' | 'failed' }> {
  const pending = await takeMcpOAuthPending(HOUSE_OWNER_EMAIL, state)
  if (!pending || pending.serverUrl !== houseCalendarUrl()) return { ok: false, reason: 'expired' }
  try {
    const tokens = await exchangeAuthorizationCode(pending, code)
    await saveMcpOAuth(HOUSE_OWNER_EMAIL, houseCalendarUrl(), tokens)
    console.log('[house-calendar] business calendar connected:', tokens.accountLabel ?? '(account label unknown)')
    return { ok: true }
  } catch (reason) {
    console.error('[house-calendar] connect failed:', reason instanceof Error ? reason.message : reason)
    return { ok: false, reason: 'failed' }
  }
}

/** Disconnect: drop the stored tokens. Nadia goes back to taking messages until it is reconnected. */
export async function disconnectHouseCalendar(): Promise<void> {
  await clearMcpOAuth(HOUSE_OWNER_EMAIL, houseCalendarUrl())
  console.log('[house-calendar] business calendar disconnected')
}

export interface HouseCalendarConfig {
  name: string
  url: string
  accessToken: string
  cacheTag: string
}

/**
 * The chat route's entry point: the server config for Will's
 * calendar, carrying a live access token — refreshing first when
 * the stored one is near expiry (the registry caches connections;
 * the cache tag carries the expiry, so a refresh rebuilds instead
 * of reusing a client holding the old token — the same policy the
 * saved-server OAuth path uses). Null when the business calendar is
 * not connected. A refresh the provider definitively rejects marks
 * the connection needs-reconnect and logs loudly, exactly like a
 * visitor's own server.
 */
export async function buildHouseCalendarConfig(): Promise<HouseCalendarConfig | null> {
  const url = houseCalendarUrl()
  let record: McpOAuthTokens | null = await getMcpOAuth(HOUSE_OWNER_EMAIL, url)
  if (!record || record.status === 'needs-reconnect') return null
  const expiresSoon = record.expiresAt ? Date.parse(record.expiresAt) < Date.now() + 120_000 : false
  if (expiresSoon) {
    if (!record.refreshToken) {
      console.error('[house-calendar] access token expired with no refresh token — marking needs-reconnect')
      await markMcpOAuthNeedsReconnect(HOUSE_OWNER_EMAIL, url)
      return null
    }
    try {
      const refreshed = await refreshOAuthTokens(record)
      await saveMcpOAuth(HOUSE_OWNER_EMAIL, url, refreshed).catch(() => {
        console.error('[house-calendar] refreshed tokens could not be saved — the new token serves this turn only')
      })
      record = refreshed
    } catch (reason) {
      if (reason instanceof OAuthTokenError && (reason.status === 400 || reason.status === 401)) {
        console.error(`[house-calendar] refresh was rejected by Google (${reason.oauthError ?? 'no error code'}) — marking needs-reconnect`)
        await markMcpOAuthNeedsReconnect(HOUSE_OWNER_EMAIL, url)
        return null
      }
      console.error('[house-calendar] refresh could not reach Google — using the stored token for this turn if it is still live')
      if (record.expiresAt && Date.parse(record.expiresAt) < Date.now()) return null
    }
  }
  return {
    name: HOUSE_CALENDAR_NAME,
    url,
    accessToken: record.accessToken,
    cacheTag: `house:${record.connectedAt}:${record.expiresAt ?? ''}`,
  }
}

/**
 * Recovery for the chat route's registry build: the calendar was
 * configured for the build but its handshake failed, which can mean
 * Google stopped accepting the stored access token early (revoked or
 * rotated — the recorded expiry is only the provider's claim).
 * Force ONE refresh now, regardless of the stored expiry, and
 * return a fresh config for one rebuild — the same second chance a
 * visitor's saved OAuth server gets in the chat route. A refresh the
 * provider definitively rejects (400/401) marks the connection
 * needs-reconnect, exactly like the expiry path above; a refresh
 * that merely cannot reach Google leaves the record untouched and
 * the calendar simply stays out for this turn.
 */
export async function recoverHouseCalendarConfig(): Promise<HouseCalendarConfig | null> {
  const url = houseCalendarUrl()
  const record = await getMcpOAuth(HOUSE_OWNER_EMAIL, url)
  if (!record || record.status === 'needs-reconnect') return null
  if (!record.refreshToken) {
    console.error('[house-calendar] calendar handshake failed and no refresh token is on file — marking needs-reconnect')
    await markMcpOAuthNeedsReconnect(HOUSE_OWNER_EMAIL, url)
    return null
  }
  try {
    const refreshed = await refreshOAuthTokens(record)
    await saveMcpOAuth(HOUSE_OWNER_EMAIL, url, refreshed).catch(() => {
      console.error('[house-calendar] recovery tokens could not be saved — the new token serves this turn only')
    })
    console.log('[house-calendar] calendar handshake had failed — tokens refreshed, rebuilding once')
    return {
      name: HOUSE_CALENDAR_NAME,
      url,
      accessToken: refreshed.accessToken,
      cacheTag: `house:${refreshed.connectedAt}:${refreshed.expiresAt ?? ''}`,
    }
  } catch (reason) {
    if (reason instanceof OAuthTokenError && (reason.status === 400 || reason.status === 401)) {
      console.error(`[house-calendar] recovery refresh was rejected by Google (${reason.oauthError ?? 'no error code'}) — marking needs-reconnect`)
      await markMcpOAuthNeedsReconnect(HOUSE_OWNER_EMAIL, url)
      return null
    }
    console.error('[house-calendar] recovery refresh could not reach Google — the calendar stays out for this turn')
    return null
  }
}
