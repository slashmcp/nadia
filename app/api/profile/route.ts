import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { type PersonProfile } from '@/lib/person'
import { houseCalendarStatus, isOwnerEmail } from '@/lib/house-calendar'
import {
  FREE_TIER_HOUSE_REPLIES_PER_MONTH,
  ensurePersonHome,
  getPersonCharterAdditions,
  getPersonHome,
  getPersonMemory,
  getPersonUsage,
  savePersonCharterAdditions,
  savePersonMemory,
  savePersonProfile,
} from '@/lib/people'
import {
  SecretsNotConfiguredError,
  SecretsWriteError,
  clearMcpOAuth,
  clearMcpToken,
  getMcpOAuthStatus,
  probeMcpOAuth,
  probeMcpToken,
  saveMcpToken,
} from '@/lib/secrets'
import { FACE_IDS, VOICE_IDS } from '@/lib/profile-options'

export const runtime = 'nodejs'

// ---------------------------------------------------------------------------
// Per-person store (Blob-backed, lib/people.ts). Personal LLM, Simli,
// and ElevenLabs API keys are never accepted or stored here — LLM BYOK
// stays strictly in the visitor's browser and goes straight to the
// provider. Only delegated MCP server tokens/OAuth connections use
// lib/secrets.ts.
// ---------------------------------------------------------------------------
async function loadProfile(email: string): Promise<PersonProfile> {
  await ensurePersonHome(email)
  const profile = await getPersonHome(email)
  const additions = await getPersonCharterAdditions(email)
  if (additions.trim()) profile.charterAdditions = additions
  return profile
}

async function storeProfile(email: string, profile: PersonProfile): Promise<void> {
  await ensurePersonHome(email)
  await savePersonProfile(email, profile)
  await savePersonCharterAdditions(email, profile.charterAdditions)
}
// ---------------------------------------------------------------------------

const MAX_CHARTER_LENGTH = 4000
const MAX_GOALS_LENGTH = 500
const MAX_MEMORY_LENGTH = 8000
const MAX_TOOLS = 32
const MAX_KEY_LENGTH = 512

const LEGACY_PERSONAL_KEY_FIELDS = [
  'simliKeyRef',
  'otariKeyRef',
  'elevenlabsKeyRef',
  'openaiKeyRef',
  'geminiKeyRef',
  'anthropicKeyRef',
] as const

function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

function keyStorageError(reason: unknown): NextResponse {
  if (reason instanceof SecretsNotConfiguredError) {
    return NextResponse.json({ error: 'Key storage is not set up yet.' }, { status: 503 })
  }
  if (reason instanceof SecretsWriteError) {
    return NextResponse.json({ error: 'Could not save your key — try again.' }, { status: 502 })
  }
  return NextResponse.json({ error: 'Could not save your key — try again.' }, { status: 502 })
}

export async function GET() {
  const session = await auth()
  const email = session?.user?.email
  if (!email) return NextResponse.json({ error: 'Sign in to see your settings.' }, { status: 401 })

  const profile = await loadProfile(email)
  const memoryMd = await getPersonMemory(email)
  const usage = await getPersonUsage(email)

  // Reconcile MCP server token and OAuth display refs against the
  // secrets store — only on PROOF of absence. An uninterpretable read
  // aborts reconcile so refs stay intact and nothing is persisted.
  const probedTokens = profile.mcpServers.filter((server) => server.tokenRef)
  const tokenStates = await Promise.all(probedTokens.map((server) => probeMcpToken(email, server.url)))
  const probedOAuth = profile.mcpServers.filter((server) => server.oauthRef)
  const oauthStates = await Promise.all(probedOAuth.map((server) => probeMcpOAuth(email, server.url)))

  probedTokens.forEach((server, index) => {
    if (tokenStates[index] === 'undecryptable') {
      console.error(`[profile] key present but undecryptable: mcp token for ${server.name}`)
    }
  })
  probedOAuth.forEach((server, index) => {
    if (oauthStates[index] === 'undecryptable') {
      console.error(`[profile] key present but undecryptable: mcp oauth for ${server.name}`)
    }
  })

  if (tokenStates.includes('unknown') || oauthStates.includes('unknown')) {
    console.error('[profile] secrets read failed — refs preserved (state: unreadable)')
  } else {
    let reconciled = false
    probedTokens.forEach((server, index) => {
      if (tokenStates[index] === 'absent') { server.tokenRef = null; reconciled = true }
    })
    probedOAuth.forEach((server, index) => {
      if (oauthStates[index] === 'absent') {
        server.oauthRef = null
        server.oauthAccount = null
        server.oauthNeedsReconnect = false
        reconciled = true
      }
    })
    // Sync the needs-reconnect flag from the stored records that
    // remain — a refresh failure in chat flips it there, and this is
    // where Settings learns about it.
    for (const server of probedOAuth) {
      if (!server.oauthRef) continue
      const status = await getMcpOAuthStatus(email, server.url)
      if (status === null) continue
      const needs = status === 'needs-reconnect'
      if (server.oauthNeedsReconnect !== needs) { server.oauthNeedsReconnect = needs; reconciled = true }
    }
    if (reconciled) await savePersonProfile(email, profile)
  }

  // The business calendar's state rides along for the owner only:
  // Settings shows its Connect/Disconnect row to Will and to nobody
  // else (lib/house-calendar.ts owns the connection itself).
  const houseCalendar = isOwnerEmail(email)
    ? await houseCalendarStatus().catch(() => null)
    : null

  return NextResponse.json({
    profile,
    memoryMd,
    ...(houseCalendar
      ? {
          houseCalendar: {
            isOwner: true,
            configured: houseCalendar.configured,
            connected: houseCalendar.connected,
            needsReconnect: houseCalendar.needsReconnect,
            accountLabel: houseCalendar.accountLabel,
          },
        }
      : {}),
    usage: {
      freeTierLimit: FREE_TIER_HOUSE_REPLIES_PER_MONTH,
      houseRepliesUsed: usage.houseChatReplies,
      houseRepliesLeft: Math.max(0, FREE_TIER_HOUSE_REPLIES_PER_MONTH - usage.houseChatReplies),
    },
  }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function PUT(request: Request) {
  const session = await auth()
  const email = session?.user?.email
  if (!email) return NextResponse.json({ error: 'Sign in to save your settings.' }, { status: 401 })

  let payload: unknown
  try { payload = await request.json() } catch { return badRequest('Please send a valid profile.') }
  const patch = (payload as { profile?: unknown })?.profile ?? payload
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return badRequest('Please send a valid profile.')

  const next: PersonProfile = { ...(await loadProfile(email)) }
  const fields = patch as Record<string, unknown>

  if (LEGACY_PERSONAL_KEY_FIELDS.some((field) => field in fields)) {
    return badRequest('Personal API keys stay in your browser and are never accepted or stored by Nadia.')
  }

  if ('faceId' in fields) {
    if (typeof fields.faceId !== 'string' || !FACE_IDS.includes(fields.faceId)) return badRequest('Please choose one of the available characters.')
    next.faceId = fields.faceId
  }
  if ('voiceId' in fields) {
    if (typeof fields.voiceId !== 'string' || !VOICE_IDS.includes(fields.voiceId.trim())) {
      return badRequest('Please choose one of the available voices.')
    }
    next.voiceId = fields.voiceId.trim()
  }
  if ('mcpTools' in fields) {
    if (!Array.isArray(fields.mcpTools) || fields.mcpTools.length > MAX_TOOLS || !fields.mcpTools.every((tool) => typeof tool === 'string' && tool.length > 0 && tool.length <= 120)) {
      return badRequest('mcpTools must be a list of tool names.')
    }
    next.mcpTools = [...fields.mcpTools]
  }
  // MCP server tokens follow the encrypted-store discipline: an entry may
  // carry a freshly typed raw token (save it), an explicit null (clear
  // it), or no token field at all (keep whatever the stored entry for
  // that URL has). A client-sent tokenRef is never trusted — refs are
  // derived from the secrets store. Operations are planned here and
  // executed just before the profile is stored, so a rejected field can
  // never strand a written token without its ref, and a failed token
  // write fails the whole save.
  const mcpTokenOps: { url: string; action: 'save' | 'clear'; rawToken?: string }[] = []
  // OAuth connections follow the same discipline: the only client
  // operation is an explicit null (Disconnect) — connecting happens
  // through the sign-in flow, never through this route, and a
  // client-sent oauthRef is never trusted.
  const mcpOAuthOps: { url: string; action: 'clear' }[] = []
  if ('mcpServers' in fields) {
    if (!Array.isArray(fields.mcpServers) || fields.mcpServers.length > 16) return badRequest('MCP servers must be a list of up to 16 servers.')
    const storedByUrl = new Map(next.mcpServers.map((server) => [server.url, server]))
    const servers: PersonProfile['mcpServers'] = []
    const seen = new Set<string>()
    for (const candidate of fields.mcpServers) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return badRequest('Each MCP server needs a name and a URL.')
      const item = candidate as Record<string, unknown>
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      const url = typeof item.url === 'string' ? item.url.trim() : ''
      if (!name || name.length > 40) return badRequest('Each MCP server needs a name of 40 characters or fewer.')
      if (!url || url.length > 500) return badRequest('Each MCP server needs a URL.')
      let parsed: URL
      try { parsed = new URL(url) } catch { return badRequest('One of the MCP server URLs is not valid.') }
      const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'
      if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) return badRequest('MCP server URLs must be https (http is allowed only for localhost).')
      if (seen.has(parsed.toString())) continue
      seen.add(parsed.toString())
      const normalized = parsed.toString()
      let tokenRef = storedByUrl.get(normalized)?.tokenRef ?? null
      const storedEntry = storedByUrl.get(normalized)
      let oauthRef = storedEntry?.oauthRef ?? null
      let oauthAccount = storedEntry?.oauthAccount ?? null
      let oauthNeedsReconnect = storedEntry?.oauthNeedsReconnect ?? false
      if ('oauth' in item) {
        if (item.oauth === null) {
          mcpOAuthOps.push({ url: normalized, action: 'clear' })
          oauthRef = null
          oauthAccount = null
          oauthNeedsReconnect = false
        } else {
          return badRequest('A server sign-in can only be disconnected here — connecting happens through its Connect button.')
        }
      }
      if ('token' in item) {
        if (item.token === null) {
          mcpTokenOps.push({ url: normalized, action: 'clear' })
          tokenRef = null
        } else if (typeof item.token === 'string') {
          const rawToken = item.token.trim()
          if (!rawToken) return badRequest('A server token must not be empty — leave the field out to keep the current token.')
          if (rawToken.startsWith('set:')) return badRequest('Please paste the full token.')
          if (rawToken.length > MAX_KEY_LENGTH) return badRequest('That server token is too long.')
          mcpTokenOps.push({ url: normalized, action: 'save', rawToken })
          tokenRef = `set:${rawToken.slice(-4)}`
        } else {
          return badRequest('A server token must be text or null.')
        }
      }
      servers.push({ name, url: normalized, addedAt: typeof item.addedAt === 'string' && item.addedAt ? item.addedAt : new Date().toISOString(), tokenRef, oauthRef, oauthAccount, oauthNeedsReconnect })
    }
    // A server dropped from the list loses its token and its OAuth
    // connection too — a secret must not outlive the connection it
    // belonged to.
    for (const stored of next.mcpServers) {
      if (!seen.has(stored.url) && stored.tokenRef) mcpTokenOps.push({ url: stored.url, action: 'clear' })
      if (!seen.has(stored.url) && stored.oauthRef) mcpOAuthOps.push({ url: stored.url, action: 'clear' })
    }
    next.mcpServers = servers
    next.mcpTools = servers.map((server) => server.name)
  }
  if ('charterAdditions' in fields) {
    if (typeof fields.charterAdditions !== 'string' || fields.charterAdditions.length > MAX_CHARTER_LENGTH) {
      return badRequest(`Charter additions must be text under ${MAX_CHARTER_LENGTH} characters.`)
    }
    next.charterAdditions = fields.charterAdditions
  }
  if ('goals' in fields) {
    if (typeof fields.goals !== 'string' || fields.goals.length > MAX_GOALS_LENGTH) {
      return badRequest(`Goals must be text under ${MAX_GOALS_LENGTH} characters.`)
    }
    next.goals = fields.goals
  }
  if ('captionsOn' in fields) {
    if (typeof fields.captionsOn !== 'boolean') {
      return badRequest('captionsOn must be true or false.')
    }
    next.captionsOn = fields.captionsOn
  }
  // Memory is the person's own file, edited whole from Settings. Unlike
  // the background saves, this write reports failure: a person deleting a
  // line must be told if the delete did not land.
  let memoryEdit: string | null = null
  if ('memoryMd' in fields) {
    if (typeof fields.memoryMd !== 'string' || fields.memoryMd.length > MAX_MEMORY_LENGTH) {
      return badRequest(`Memory must be text under ${MAX_MEMORY_LENGTH} characters.`)
    }
    memoryEdit = fields.memoryMd
  }

  // Execute the planned MCP token writes now — after every field has
  // validated, before the profile carrying their refs is stored. A
  // failed write fails the whole save.
  for (const op of mcpTokenOps) {
    try {
      if (op.action === 'save') await saveMcpToken(email, op.url, op.rawToken as string)
      else await clearMcpToken(email, op.url)
    } catch (reason) {
      return keyStorageError(reason)
    }
  }
  for (const op of mcpOAuthOps) {
    try {
      await clearMcpOAuth(email, op.url)
    } catch (reason) {
      return keyStorageError(reason)
    }
  }

  await storeProfile(email, next)
  if (memoryEdit !== null && !(await savePersonMemory(email, memoryEdit))) {
    return NextResponse.json(
      { error: 'Your other settings saved, but the memory edit did not — please try saving again.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  return NextResponse.json(
    { profile: next, ...(memoryEdit !== null ? { memoryMd: memoryEdit } : {}) },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
