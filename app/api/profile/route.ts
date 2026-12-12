import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { type PersonProfile } from '@/lib/person'
import { ensurePersonHome, getPersonCharterAdditions, getPersonHome, savePersonCharterAdditions, savePersonProfile } from '@/lib/people'
import { FACE_IDS, VOICE_IDS } from '@/lib/profile-options'

export const runtime = 'nodejs'

// ---------------------------------------------------------------------------
// Per-person store seam (Blob-backed, lib/people.ts). Until Will provisions
// the Blob store these degrade to DEFAULT_PROFILE / no-op saves, so the
// panel works but does not persist across loads. Charter additions live in
// charter.md (the file chat reads); the profile field mirrors it.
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
const MAX_TOOLS = 32

function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 })
}

/**
 * A key field arrives either as null (clear it), an already-masked ref
 * ("set:<last4>", kept as-is), or a freshly typed raw key — which is stored
 * ONLY as the masked ref `set:<last4>`. The raw key is never stored and
 * never echoed back.
 */
function toKeyRef(value: unknown, field: string): { ref: string | null } | { error: string } {
  if (value === null) return { ref: null }
  if (typeof value !== 'string') return { error: `${field} must be a string or null.` }
  const trimmed = value.trim()
  if (!trimmed) return { error: `${field} must not be empty.` }
  if (trimmed.startsWith('set:')) return { ref: trimmed.slice(0, 24) }
  return { ref: `set:${trimmed.slice(-4)}` }
}

export async function GET() {
  const session = await auth()
  const email = session?.user?.email
  if (!email) return NextResponse.json({ error: 'Sign in to see your settings.' }, { status: 401 })
  return NextResponse.json({ profile: await loadProfile(email) }, { headers: { 'Cache-Control': 'no-store' } })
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
  if ('voiceId' in fields) {
    if (typeof fields.voiceId !== 'string' || !VOICE_IDS.includes(fields.voiceId)) return badRequest('Please choose one of the available voices.')
    next.voiceId = fields.voiceId
  }
  if ('simliKeyRef' in fields) {
    const result = toKeyRef(fields.simliKeyRef, 'simliKeyRef')
    if ('error' in result) return badRequest(result.error)
    next.simliKeyRef = result.ref
  }
  if ('otariKeyRef' in fields) {
    const result = toKeyRef(fields.otariKeyRef, 'otariKeyRef')
    if ('error' in result) return badRequest(result.error)
    next.otariKeyRef = result.ref
  }
  if ('mcpTools' in fields) {
    if (!Array.isArray(fields.mcpTools) || fields.mcpTools.length > MAX_TOOLS || !fields.mcpTools.every((tool) => typeof tool === 'string' && tool.length > 0 && tool.length <= 120)) {
      return badRequest('mcpTools must be a list of tool names.')
    }
    next.mcpTools = [...fields.mcpTools]
  }
  if ('charterAdditions' in fields) {
    if (typeof fields.charterAdditions !== 'string' || fields.charterAdditions.length > MAX_CHARTER_LENGTH) {
      return badRequest(`Charter additions must be text under ${MAX_CHARTER_LENGTH} characters.`)
    }
    next.charterAdditions = fields.charterAdditions
  }

  await storeProfile(email, next)
  return NextResponse.json({ profile: next }, { headers: { 'Cache-Control': 'no-store' } })
}
