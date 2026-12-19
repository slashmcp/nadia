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
  clearPersonKey,
  getMcpOAuthStatus,
  getPersonKey,
  personHasKey,
  probeMcpOAuth,
  probeMcpToken,
  probePersonKey,
  saveMcpToken,
  savePersonKey,
  type PersonKeyKind,
} from '@/lib/secrets'
import { FACE_IDS, VOICE_IDS } from '@/lib/profile-options'
import { personalProvider } from '@/lib/llm-providers'

export const runtime = 'nodejs'

// ---------------------------------------------------------------------------
// Per-person store (Blob-backed, lib/people.ts). The Blob store is
// provisioned and live; the degradation guards in lib/people.ts remain
// so a missing store still yields DEFAULT_PROFILE / no-op saves for
// profile fields. Secrets are the exception: lib/secrets.ts fails
// loudly, because a key save that did not happen must be an error the
// person sees. Charter additions live in charter.md (the file chat
// reads); the profile field mirrors it.
//
// Raw keys are stored ONLY in the encrypted secrets store
// (lib/secrets.ts). This route never reads a raw key back: profile.json
// carries only the masked ref `set:<last4>`, and refs are reconciled
// against the secrets store on every GET — a ref PROVEN to have no
// secret behind it is cleared (an unreadable secrets store clears
// nothing), and a client-sent ref is never trusted as proof a key
// exists.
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

function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

type KeyFieldOutcome = { ref: string | null } | { response: NextResponse }

function keyStorageError(reason: unknown): NextResponse {
  if (reason instanceof SecretsNotConfiguredError) {
    return NextResponse.json({ error: 'Key storage is not set up yet.' }, { status: 503 })
  }
  if (reason instanceof SecretsWriteError) {
    return NextResponse.json({ error: 'Could not save your key — try again.' }, { status: 502 })
  }
  return NextResponse.json({ error: 'Could not save your key — try again.' }, { status: 502 })
}

/** Prove a candidate Otari key authenticates against the chat endpoint (costs no chat quota). */
async function validateOtariKey(rawKey: string): Promise<'ok' | 'rejected' | 'unreachable'> {
  const baseUrl = process.env.LLM_BASE_URL
  if (!baseUrl) return 'unreachable'
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, {
      headers: { authorization: `Bearer ${rawKey}` },
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    })
    if (response.ok) return 'ok'
    if (response.status === 401 || response.status === 403) return 'rejected'
    return 'unreachable'
  } catch {
    return 'unreachable'
  }
}

/**
 * Prove a candidate LLM provider key actually works for Nadia: first
 * that it authenticates (model list — spends nothing), then that it
 * can chat on the EXACT model the chat route will call for this
 * provider (lib/llm-providers.ts — a one-line test chat, the smallest
 * spend that proves the pairing). The second step exists because a
 * key can list models happily while the routed model 404s for it —
 * Google retired gemini-2.5-flash for new-user keys, and every such
 * key saved cleanly under list-only validation, then failed at every
 * chat turn (diagnosed Dec 15). A pairing that cannot chat fails
 * here, at save time, with a plain message.
 */
async function validateProviderKey(kind: 'openai' | 'gemini' | 'anthropic', rawKey: string): Promise<'ok' | 'rejected' | 'unreachable'> {
  try {
    const url = kind === 'openai'
      ? 'https://api.openai.com/v1/models'
      : kind === 'gemini'
        ? 'https://generativelanguage.googleapis.com/v1beta/openai/models'
        : 'https://api.anthropic.com/v1/models'
    const headers: Record<string, string> = kind === 'anthropic'
      ? { 'x-api-key': rawKey, 'anthropic-version': '2023-06-01' }
      : { authorization: `Bearer ${rawKey}` }
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(10000), cache: 'no-store' })
    if (!response.ok) {
      // 400 counts as a rejection too: Google answers a bad key with
      // 400 API_KEY_INVALID even on the model list, and a bare GET
      // with an auth header has no request shape of ours to blame.
      if (response.status === 400 || response.status === 401 || response.status === 403) return 'rejected'
      return 'unreachable'
    }
  } catch {
    return 'unreachable'
  }
  const provider = personalProvider(kind)
  try {
    const response = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${rawKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: provider.model,
        messages: [{ role: 'user', content: 'Say ok.' }],
        ...(provider.temperature !== undefined ? { temperature: provider.temperature } : {}),
        ...(provider.reasoningEffort ? { reasoning_effort: provider.reasoningEffort } : {}),
        [provider.tokenLimitField]: 16,
      }),
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
    })
    if (response.ok) return 'ok'
    // 400 included: the request shape is identical for every key (a
    // real key passes it — see the harness), so a 400 here is the
    // key's own problem (e.g. Google's API_KEY_INVALID), not ours.
    if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404) return 'rejected'
    return 'unreachable'
  } catch {
    return 'unreachable'
  }
}

/** Prove a candidate ElevenLabs key authenticates (reads the account's own user record; generates no speech, spends no characters). */
async function validateElevenLabsKey(rawKey: string): Promise<'ok' | 'rejected' | 'unreachable'> {
  try {
    const response = await fetch('https://api.elevenlabs.io/v1/user', {
      headers: { 'xi-api-key': rawKey },
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    })
    if (response.ok) return 'ok'
    if (response.status === 401 || response.status === 403) return 'rejected'
    return 'unreachable'
  } catch {
    return 'unreachable'
  }
}

/**
 * Resolve a custom ElevenLabs voice — given as a voice ID or a voice
 * name — against the voices on the person's own account, returning the
 * canonical voice ID. Custom voices only ever run on the person's own
 * key, so without one there is nothing to resolve against. The raw key
 * is used server-side only and never leaves this route.
 */
async function resolveElevenLabsVoice(email: string, query: string): Promise<string | 'no-key' | 'not-found' | 'unreachable'> {
  const key = await getPersonKey(email, 'elevenlabs')
  if (!key) return 'no-key'
  try {
    const response = await fetch('https://api.elevenlabs.io/v1/voices', {
      headers: { 'xi-api-key': key },
      signal: AbortSignal.timeout(10000),
      cache: 'no-store',
    })
    if (!response.ok) return 'unreachable'
    const data = (await response.json()) as { voices?: { voice_id?: unknown; name?: unknown }[] }
    const voices = Array.isArray(data.voices) ? data.voices : []
    const wanted = query.toLowerCase()
    for (const voice of voices) {
      const id = typeof voice.voice_id === 'string' ? voice.voice_id : ''
      const name = typeof voice.name === 'string' ? voice.name : ''
      if (id && (id === query || name.toLowerCase() === wanted)) return id
    }
    return 'not-found'
  } catch {
    return 'unreachable'
  }
}

type KeyPlan =
  | { action: 'keep' }
  | { action: 'clear' }
  | { action: 'save'; rawKey: string }

/**
 * Plan one key field from a settings save — validation only, no
 * writes. The field arrives as null (clear the key), the current masked
 * ref (no change), or a freshly typed raw key. A `set:` string that is
 * not the current ref is a masked note, not a key, and is refused:
 * refs are derived from the secrets store, never trusted from clients.
 * Planning runs for every key field before any write happens, so a
 * rejected field can never leave a secret written without its ref.
 */
async function planKeyChange(
  kind: PersonKeyKind,
  value: unknown,
  currentRef: string | null,
  field: string,
): Promise<{ plan: KeyPlan } | { response: NextResponse }> {
  if (value === null) return { plan: { action: 'clear' } }
  if (typeof value !== 'string') return { response: badRequest(`${field} must be a string or null.`) }
  const trimmed = value.trim()
  if (!trimmed) return { response: badRequest(`${field} must not be empty.`) }
  if (trimmed === currentRef) return { plan: { action: 'keep' } }
  if (trimmed.startsWith('set:')) return { response: badRequest('Please paste the full key.') }
  if (trimmed.length > MAX_KEY_LENGTH) return { response: badRequest(`${field} is too long.`) }

  if (kind === 'otari') {
    const verdict = await validateOtariKey(trimmed)
    if (verdict === 'rejected') return { response: badRequest('Your Otari key was not accepted — check it and try again.') }
    if (verdict === 'unreachable') return { response: badRequest('Couldn’t check that key — try again.') }
  }
  if (kind === 'elevenlabs') {
    const verdict = await validateElevenLabsKey(trimmed)
    if (verdict === 'rejected') return { response: badRequest('Your ElevenLabs key was not accepted — check it and try again.') }
    if (verdict === 'unreachable') return { response: badRequest('Couldn’t check that key — try again.') }
  }
  if (kind === 'openai' || kind === 'gemini' || kind === 'anthropic') {
    const label = kind === 'openai' ? 'OpenAI' : kind === 'gemini' ? 'Gemini' : 'Anthropic'
    const verdict = await validateProviderKey(kind, trimmed)
    if (verdict === 'rejected') return { response: badRequest(`Your ${label} key was not accepted — check it and try again.`) }
    if (verdict === 'unreachable') return { response: badRequest('Couldn’t check that key — try again.') }
  }
  return { plan: { action: 'save', rawKey: trimmed } }
}

/**
 * Execute a planned key change. A raw key is written to the secrets
 * store FIRST, and only then does the profile keep its masked ref — a
 * ref never points at a secret that is not there.
 */
async function executeKeyChange(email: string, kind: PersonKeyKind, plan: KeyPlan, currentRef: string | null): Promise<KeyFieldOutcome> {
  if (plan.action === 'keep') return { ref: currentRef }
  try {
    if (plan.action === 'clear') {
      await clearPersonKey(email, kind)
      return { ref: null }
    }
    await savePersonKey(email, kind, plan.rawKey)
    return { ref: `set:${plan.rawKey.slice(-4)}` }
  } catch (reason) {
    return { response: keyStorageError(reason) }
  }
}

export async function GET() {
  const session = await auth()
  const email = session?.user?.email
  if (!email) return NextResponse.json({ error: 'Sign in to see your settings.' }, { status: 401 })

  const profile = await loadProfile(email)
  const memoryMd = await getPersonMemory(email)

  const [otariOnFile, usage] = await Promise.all([
    personHasKey(email, 'otari'),
    getPersonUsage(email),
  ])

  // Reconcile display refs against the secrets store — but only on
  // PROOF of absence. The probes keep three situations apart that a
  // boolean "on file" check collapses into one: the slot is genuinely
  // empty (keys saved before the secrets store existed kept only the
  // note — those refs SHOULD clear, so the panel tells the truth),
  // the read cannot be interpreted (Blob hiccup, unconfigured store,
  // missing master key), and the slot is present but no longer
  // decrypts. The collapsed check let one transient read failure
  // during any Settings load permanently orphan every stored secret
  // behind its ref. Now an uninterpretable read aborts the whole
  // reconcile — refs stay intact, nothing is persisted, and the
  // failure is logged. A present-but-undecryptable secret is a real
  // failure, not an absence: its ref stays and it is logged
  // distinctly, so the next occurrence is diagnosable from the logs
  // instead of silent.
  const KEY_REF_FIELDS = [
    ['simli', 'simliKeyRef'],
    ['otari', 'otariKeyRef'],
    ['elevenlabs', 'elevenlabsKeyRef'],
    ['openai', 'openaiKeyRef'],
    ['gemini', 'geminiKeyRef'],
    ['anthropic', 'anthropicKeyRef'],
  ] as const
  const probedKeys = KEY_REF_FIELDS.filter(([, field]) => profile[field])
  const keyStates = await Promise.all(probedKeys.map(([kind]) => probePersonKey(email, kind)))
  // The same reconcile for MCP server tokens: a server whose token is
  // provably not in the secrets store shows as tokenless, so Settings
  // (and Nadia's "cannot connect yet" honesty) tells the truth.
  const probedTokens = profile.mcpServers.filter((server) => server.tokenRef)
  const tokenStates = await Promise.all(probedTokens.map((server) => probeMcpToken(email, server.url)))
  // The same reconcile for MCP OAuth connections: a connection whose
  // token record is provably not in the secrets store shows as
  // disconnected, and one whose refresh has failed shows its
  // needs-reconnect state — Settings tells the truth either way.
  const probedOAuth = profile.mcpServers.filter((server) => server.oauthRef)
  const oauthStates = await Promise.all(probedOAuth.map((server) => probeMcpOAuth(email, server.url)))

  probedKeys.forEach(([kind], index) => {
    if (keyStates[index] === 'undecryptable') {
      console.error(`[profile] key present but undecryptable: ${kind}`)
    }
  })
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

  if (keyStates.includes('unknown') || tokenStates.includes('unknown') || oauthStates.includes('unknown')) {
    console.error('[profile] secrets read failed — refs preserved (state: unreadable)')
  } else {
    let reconciled = false
    probedKeys.forEach(([, field], index) => {
      if (keyStates[index] === 'absent') { profile[field] = null; reconciled = true }
    })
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
      otariKeyOnFile: otariOnFile,
      lastMintFailedAt: usage.lastMintFailedAt,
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

  if ('faceId' in fields) {
    if (typeof fields.faceId !== 'string' || !FACE_IDS.includes(fields.faceId)) return badRequest('Please choose one of the available characters.')
    next.faceId = fields.faceId
  }
  // A built-in voice applies immediately. A custom ElevenLabs voice
  // (an ID or a name) is resolved AFTER the key changes below execute,
  // so a key and its first custom voice can arrive in the same save.
  let pendingCustomVoice: string | null = null
  if ('voiceId' in fields) {
    if (typeof fields.voiceId !== 'string' || !fields.voiceId.trim()) return badRequest('Please choose one of the available voices.')
    const requested = fields.voiceId.trim()
    if (VOICE_IDS.includes(requested)) next.voiceId = requested
    else if (requested.startsWith('kokoro:')) return badRequest('That Kokoro voice is not available.')
    else pendingCustomVoice = requested
  }
  // Key fields: plan (validate) everything before writing anything,
  // then execute — so one bad field cannot strand a written secret
  // without its profile ref.
  const simliPlan = 'simliKeyRef' in fields
    ? await planKeyChange('simli', fields.simliKeyRef, next.simliKeyRef, 'simliKeyRef')
    : null
  if (simliPlan && 'response' in simliPlan) return simliPlan.response
  const otariPlan = 'otariKeyRef' in fields
    ? await planKeyChange('otari', fields.otariKeyRef, next.otariKeyRef, 'otariKeyRef')
    : null
  if (otariPlan && 'response' in otariPlan) return otariPlan.response
  const elevenlabsPlan = 'elevenlabsKeyRef' in fields
    ? await planKeyChange('elevenlabs', fields.elevenlabsKeyRef, next.elevenlabsKeyRef, 'elevenlabsKeyRef')
    : null
  if (elevenlabsPlan && 'response' in elevenlabsPlan) return elevenlabsPlan.response
  if (simliPlan) {
    const outcome = await executeKeyChange(email, 'simli', simliPlan.plan, next.simliKeyRef)
    if ('response' in outcome) return outcome.response
    next.simliKeyRef = outcome.ref
  }
  if (otariPlan) {
    const outcome = await executeKeyChange(email, 'otari', otariPlan.plan, next.otariKeyRef)
    if ('response' in outcome) return outcome.response
    next.otariKeyRef = outcome.ref
  }
  if (elevenlabsPlan) {
    const outcome = await executeKeyChange(email, 'elevenlabs', elevenlabsPlan.plan, next.elevenlabsKeyRef)
    if ('response' in outcome) return outcome.response
    next.elevenlabsKeyRef = outcome.ref
  }
  // LLM provider keys (OpenAI / Gemini / Anthropic): same plan-then-
  // execute discipline as the keys above, looped because the three are
  // handled identically.
  for (const kind of ['openai', 'gemini', 'anthropic'] as const) {
    const field = `${kind}KeyRef` as const
    if (!(field in fields)) continue
    const planned = await planKeyChange(kind, fields[field], next[field], field)
    if ('response' in planned) return planned.response
    const outcome = await executeKeyChange(email, kind, planned.plan, next[field])
    if ('response' in outcome) return outcome.response
    next[field] = outcome.ref
  }
  if (pendingCustomVoice) {
    const resolved = await resolveElevenLabsVoice(email, pendingCustomVoice)
    if (resolved === 'no-key') return badRequest('Add your ElevenLabs key first — custom voices run on your own key.')
    if (resolved === 'unreachable') return badRequest('Couldn’t check that voice against your ElevenLabs account — try again.')
    if (resolved === 'not-found') return badRequest('That voice isn’t on your ElevenLabs account — check the name or ID.')
    next.voiceId = resolved
  }
  if ('mcpTools' in fields) {
    if (!Array.isArray(fields.mcpTools) || fields.mcpTools.length > MAX_TOOLS || !fields.mcpTools.every((tool) => typeof tool === 'string' && tool.length > 0 && tool.length <= 120)) {
      return badRequest('mcpTools must be a list of tool names.')
    }
    next.mcpTools = [...fields.mcpTools]
  }
  // MCP server tokens follow the key fields' discipline: an entry may
  // carry a freshly typed raw token (save it), an explicit null (clear
  // it), or no token field at all (keep whatever the stored entry for
  // that URL has). A client-sent tokenRef is never trusted — refs are
  // derived from the secrets store, exactly like the key refs above.
  // Operations are planned here and executed just before the profile
  // is stored, so a rejected field can never strand a written token
  // without its ref, and a failed token write fails the whole save.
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
  if ('brainPreference' in fields) {
    if (fields.brainPreference !== 'house' && fields.brainPreference !== 'mine') {
      return badRequest('Please choose how Nadia runs — the free house service or your own key.')
    }
    next.brainPreference = fields.brainPreference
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
  // failed write fails the whole save, like a key write does.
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
