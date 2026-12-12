import { get, head, put } from '@vercel/blob'
import { DEFAULT_PROFILE, personKeyFromEmail, type PersonProfile } from '@/lib/person'

/**
 * Per-person home in Vercel Blob storage.
 *
 * Every signed-in person gets one home under people/<personKey>/:
 * - profile.json — their PersonProfile (key fields are references only)
 * - memory.md — their memory file (starts empty)
 * - charter.md — their charter additions (starts empty)
 * - receipts.json — their receipts array (starts empty)
 *
 * The store is optional until it is provisioned: when
 * BLOB_READ_WRITE_TOKEN is unset, every function here degrades to
 * defaults/empty results and never throws, so the live site behaves
 * exactly as it did before the store existed.
 */

const PROFILE_FILE = 'profile.json'
const MEMORY_FILE = 'memory.md'
const CHARTER_FILE = 'charter.md'
const RECEIPTS_FILE = 'receipts.json'

function blobConfigured(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN?.trim())
}

function personPath(email: string, file: string): string {
  return `people/${personKeyFromEmail(email)}/${file}`
}

function cloneDefaultProfile(): PersonProfile {
  return { ...DEFAULT_PROFILE, mcpTools: [...DEFAULT_PROFILE.mcpTools] }
}

function mergeProfile(value: unknown): PersonProfile {
  if (!value || typeof value !== 'object') return cloneDefaultProfile()
  const stored = value as Partial<PersonProfile>
  return {
    faceId: typeof stored.faceId === 'string' && stored.faceId ? stored.faceId : DEFAULT_PROFILE.faceId,
    voiceId: typeof stored.voiceId === 'string' && stored.voiceId ? stored.voiceId : DEFAULT_PROFILE.voiceId,
    simliKeyRef: typeof stored.simliKeyRef === 'string' ? stored.simliKeyRef : null,
    otariKeyRef: typeof stored.otariKeyRef === 'string' ? stored.otariKeyRef : null,
    mcpTools: Array.isArray(stored.mcpTools) ? stored.mcpTools.filter((tool): tool is string => typeof tool === 'string') : [],
    charterAdditions: typeof stored.charterAdditions === 'string' ? stored.charterAdditions : '',
  }
}

async function readBlobText(email: string, file: string): Promise<string | null> {
  if (!blobConfigured() || !email) return null
  try {
    const result = await get(personPath(email, file), { access: 'private' })
    if (!result || result.statusCode !== 200 || !result.stream) return null
    return await new Response(result.stream).text()
  } catch {
    return null
  }
}

async function blobExists(email: string, file: string): Promise<boolean> {
  if (!blobConfigured() || !email) return false
  try {
    await head(personPath(email, file))
    return true
  } catch {
    return false
  }
}

async function putIfMissing(email: string, file: string, body: string, contentType: string): Promise<void> {
  if (await blobExists(email, file)) return
  try {
    await put(personPath(email, file), body, {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType,
    })
  } catch {
    // Another request may have created it first, or the store may be
    // unavailable — either way, home creation must never break chat.
  }
}

/**
 * Create the person's home (any missing starter files). Idempotent.
 * No-op when Blob is not configured.
 */
export async function ensurePersonHome(email: string): Promise<void> {
  if (!blobConfigured() || !email) return
  await Promise.all([
    putIfMissing(email, PROFILE_FILE, JSON.stringify(cloneDefaultProfile(), null, 2), 'application/json'),
    putIfMissing(email, MEMORY_FILE, '', 'text/markdown'),
    putIfMissing(email, CHARTER_FILE, '', 'text/markdown'),
    putIfMissing(email, RECEIPTS_FILE, '[]', 'application/json'),
  ])
}

/**
 * The person's stored profile, merged over DEFAULT_PROFILE so new fields
 * always have a sane value. Returns DEFAULT_PROFILE when nothing is stored
 * or the store is not configured. Never creates files — creation is
 * ensurePersonHome's job.
 */
export async function getPersonHome(email: string): Promise<PersonProfile> {
  const text = await readBlobText(email, PROFILE_FILE)
  if (!text) return cloneDefaultProfile()
  try {
    return mergeProfile(JSON.parse(text))
  } catch {
    return cloneDefaultProfile()
  }
}

/** The person's memory file text, or '' when none is stored. */
export async function getPersonMemory(email: string): Promise<string> {
  return (await readBlobText(email, MEMORY_FILE)) ?? ''
}

/** The person's charter additions text, or '' when none is stored. */
export async function getPersonCharterAdditions(email: string): Promise<string> {
  return (await readBlobText(email, CHARTER_FILE)) ?? ''
}

/**
 * Persist the person's profile to people/<personKey>/profile.json.
 * No-op when Blob is not configured.
 */
export async function savePersonProfile(email: string, profile: PersonProfile): Promise<void> {
  if (!blobConfigured() || !email) return
  try {
    await put(personPath(email, PROFILE_FILE), JSON.stringify(mergeProfile(profile), null, 2), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    })
  } catch {
    // Saving must never take the site down; the caller keeps the
    // in-memory profile for this request.
  }
}

/**
 * Persist the person's charter additions to people/<personKey>/charter.md.
 * The settings panel edits additions through the profile; the file is the
 * canonical copy the chat route reads. No-op when Blob is not configured.
 */
export async function savePersonCharterAdditions(email: string, text: string): Promise<void> {
  if (!blobConfigured() || !email) return
  try {
    await put(personPath(email, CHARTER_FILE), text, {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'text/markdown',
    })
  } catch {
    // Same rule as savePersonProfile: never take the site down.
  }
}
