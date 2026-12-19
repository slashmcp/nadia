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
 * - usage.json — their free-tier counters (starts at zero)
 * - secrets.json — their encrypted API keys (lib/secrets.ts only)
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
const USAGE_FILE = 'usage.json'

/**
 * The free tier: how many house-key chat replies a signed-in person
 * gets per calendar month (UTC) before Nadia runs on their own Otari
 * key. One named constant on purpose — Will tunes the number here,
 * never the code around it.
 */
export const FREE_TIER_HOUSE_REPLIES_PER_MONTH = 250

/** Per-person usage counters (free-tier meter + face-key check note). */
export interface PersonUsage {
  /** Successful chat replies served on the house LLM key this period. */
  houseChatReplies: number
  /** Calendar month the counter belongs to, 'YYYY-MM' in UTC. */
  period: string
  /** ISO timestamp of the last failed mint on the person's own Simli key, or null. */
  lastMintFailedAt: string | null
  /**
   * Setup-nudge bookkeeping (her second job): how many times each
   * missing ENV item has been offered, by item id. An item is offered
   * at most twice — one ask, one soft reminder — and a decline retires
   * it at 99. Lifetime counters: they do NOT reset with the period.
   */
  setupNudges: Record<string, number>
  /** The item most recently offered, so a decline retires exactly it. */
  setupNudgeLast: string | null
}

function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7)
}

function defaultUsage(): PersonUsage {
  return { houseChatReplies: 0, period: currentPeriod(), lastMintFailedAt: null, setupNudges: {}, setupNudgeLast: null }
}

function mergeUsage(value: unknown): PersonUsage {
  const usage = defaultUsage()
  if (!value || typeof value !== 'object') return usage
  const stored = value as Partial<PersonUsage>
  if (typeof stored.lastMintFailedAt === 'string') usage.lastMintFailedAt = stored.lastMintFailedAt
  // A counter from a previous month reads as zero; it is rewritten on
  // the next increment.
  if (stored.period === usage.period && typeof stored.houseChatReplies === 'number' && stored.houseChatReplies > 0) {
    usage.houseChatReplies = Math.floor(stored.houseChatReplies)
  }
  if (stored.setupNudges && typeof stored.setupNudges === 'object' && !Array.isArray(stored.setupNudges)) {
    for (const [item, count] of Object.entries(stored.setupNudges)) {
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) usage.setupNudges[item] = Math.floor(count)
    }
  }
  if (typeof stored.setupNudgeLast === 'string' && stored.setupNudgeLast) usage.setupNudgeLast = stored.setupNudgeLast
  return usage
}

/** A receipt appended to receipts.json — today only memory writes create them. */
export interface PersonReceipt {
  type: 'memory_write'
  /** ISO timestamp of the write. */
  at: string
  /** The exact text that was written. */
  text: string
  /** The email of the person who approved the write. */
  approvedBy: string
}

function blobConfigured(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN?.trim())
}

function personPath(email: string, file: string): string {
  return `people/${personKeyFromEmail(email)}/${file}`
}

function cloneDefaultProfile(): PersonProfile {
  return { ...DEFAULT_PROFILE, mcpTools: [...DEFAULT_PROFILE.mcpTools], mcpServers: [...DEFAULT_PROFILE.mcpServers] }
}

function parseMcpServers(value: unknown): PersonProfile['mcpServers'] {
  if (!Array.isArray(value)) return []
  const servers: PersonProfile['mcpServers'] = []
  for (const candidate of value) {
    if (!candidate || typeof candidate !== 'object') continue
    const item = candidate as Record<string, unknown>
    if (typeof item.name !== 'string' || !item.name.trim() || typeof item.url !== 'string' || !item.url.trim()) continue
    servers.push({
      name: item.name.trim().slice(0, 40),
      url: item.url.trim().slice(0, 500),
      addedAt: typeof item.addedAt === 'string' ? item.addedAt : '',
      // Only a masked ref survives the round trip — anything else a
      // stored profile claims here is dropped, never trusted.
      tokenRef: typeof item.tokenRef === 'string' && item.tokenRef.startsWith('set:') ? item.tokenRef.slice(0, 24) : null,
      oauthRef: typeof item.oauthRef === 'string' && item.oauthRef.startsWith('set:') ? item.oauthRef.slice(0, 24) : null,
      oauthAccount: typeof item.oauthAccount === 'string' && item.oauthAccount ? item.oauthAccount.slice(0, 120) : null,
      oauthNeedsReconnect: item.oauthNeedsReconnect === true,
    })
    if (servers.length >= 16) break
  }
  return servers
}

function mergeProfile(value: unknown): PersonProfile {
  if (!value || typeof value !== 'object') return cloneDefaultProfile()
  const stored = value as Partial<PersonProfile>
  return {
    faceId: typeof stored.faceId === 'string' && stored.faceId ? stored.faceId : DEFAULT_PROFILE.faceId,
    voiceId: typeof stored.voiceId === 'string' && stored.voiceId ? stored.voiceId : DEFAULT_PROFILE.voiceId,
    simliKeyRef: typeof stored.simliKeyRef === 'string' ? stored.simliKeyRef : null,
    otariKeyRef: typeof stored.otariKeyRef === 'string' ? stored.otariKeyRef : null,
    elevenlabsKeyRef: typeof stored.elevenlabsKeyRef === 'string' ? stored.elevenlabsKeyRef : null,
    openaiKeyRef: typeof stored.openaiKeyRef === 'string' ? stored.openaiKeyRef : null,
    geminiKeyRef: typeof stored.geminiKeyRef === 'string' ? stored.geminiKeyRef : null,
    anthropicKeyRef: typeof stored.anthropicKeyRef === 'string' ? stored.anthropicKeyRef : null,
    brainPreference: stored.brainPreference === 'mine' ? 'mine' : 'house',
    mcpTools: Array.isArray(stored.mcpTools) ? stored.mcpTools.filter((tool): tool is string => typeof tool === 'string') : [],
    mcpServers: parseMcpServers(stored.mcpServers),
    charterAdditions: typeof stored.charterAdditions === 'string' ? stored.charterAdditions : '',
    goals: typeof stored.goals === 'string' ? stored.goals : '',
    captionsOn: typeof stored.captionsOn === 'boolean' ? stored.captionsOn : DEFAULT_PROFILE.captionsOn,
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
    putIfMissing(email, USAGE_FILE, JSON.stringify(defaultUsage(), null, 2), 'application/json'),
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

/**
 * Replace the person's memory file with the given text. Reports success —
 * an explicit edit from Settings (above all, a delete) must never fail
 * silently the way a background save may.
 */
export async function savePersonMemory(email: string, text: string): Promise<boolean> {
  return putBlobText(email, MEMORY_FILE, text, 'text/markdown')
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

/** Write a home file, reporting success — for flows that must know. */
async function putBlobText(email: string, file: string, body: string, contentType: string): Promise<boolean> {
  if (!blobConfigured() || !email) return false
  try {
    await put(personPath(email, file), body, {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType,
    })
    return true
  } catch {
    return false
  }
}

/**
 * The person's usage counters. A counter stored under a previous
 * month's period reads as zero (see mergeUsage). Returns zeroes when
 * nothing is stored or the store is not configured.
 */
export async function getPersonUsage(email: string): Promise<PersonUsage> {
  const text = await readBlobText(email, USAGE_FILE)
  if (!text) return defaultUsage()
  try {
    return mergeUsage(JSON.parse(text))
  } catch {
    return defaultUsage()
  }
}

async function savePersonUsage(email: string, usage: PersonUsage): Promise<void> {
  await putBlobText(email, USAGE_FILE, JSON.stringify(usage, null, 2), 'application/json')
}

// Usage read-modify-write cycles are serialized per person inside this
// process, so two tabs chatting at once cannot lose an increment to a
// stale read. (Blob offers no compare-and-swap; this is the simple
// serialization the meter gets.)
const usageChains = new Map<string, Promise<unknown>>()

function serializeUsage<T>(email: string, work: () => Promise<T>): Promise<T> {
  const key = personKeyFromEmail(email)
  const previous = usageChains.get(key) ?? Promise.resolve()
  const run = previous.then(work, work)
  usageChains.set(key, run)
  void run.then(
    () => { if (usageChains.get(key) === run) usageChains.delete(key) },
    () => { if (usageChains.get(key) === run) usageChains.delete(key) },
  )
  return run
}

/**
 * Count one successful house-key chat reply for the person and return
 * the updated usage. Only house-key replies are counted — a person on
 * their own Otari key is never metered.
 */
/**
 * Record a setup nudge: an offer made for a missing ENV item, or its
 * retirement after a decline. Serialized with the other usage writes.
 */
export async function recordSetupNudge(email: string, item: string, mode: 'offer' | 'exhaust'): Promise<PersonUsage> {
  return serializeUsage(email, async () => {
    const usage = await getPersonUsage(email)
    if (mode === 'exhaust') {
      usage.setupNudges = { ...usage.setupNudges, [item]: 99 }
    } else {
      usage.setupNudges = { ...usage.setupNudges, [item]: (usage.setupNudges[item] ?? 0) + 1 }
      usage.setupNudgeLast = item
    }
    await savePersonUsage(email, usage)
    return usage
  })
}

export async function incrementHouseChatUsage(email: string): Promise<PersonUsage> {
  return serializeUsage(email, async () => {
    const usage = await getPersonUsage(email)
    usage.houseChatReplies += 1
    usage.period = currentPeriod()
    await savePersonUsage(email, usage)
    return usage
  })
}

/**
 * Record (or clear, with null) the last failed mint on the person's own
 * Simli key, so Settings can show a "last check failed" note. Stores
 * only the fact and the time — never any key material.
 */
export async function recordSimliMintFailure(email: string, failedAt: string | null): Promise<void> {
  await serializeUsage(email, async () => {
    const usage = await getPersonUsage(email)
    if (usage.lastMintFailedAt === failedAt) return
    usage.lastMintFailedAt = failedAt
    await savePersonUsage(email, usage)
  })
}

/**
 * Append an approved fact to the person's memory.md (its own paragraph).
 * Returns whether the write landed — the memory route must not claim a
 * write that did not happen.
 */
export async function appendPersonMemory(email: string, text: string): Promise<boolean> {
  const existing = (await readBlobText(email, MEMORY_FILE)) ?? ''
  const next = existing.trim() ? `${existing.replace(/\s+$/, '')}\n\n${text}` : text
  return putBlobText(email, MEMORY_FILE, next, 'text/markdown')
}

/**
 * Append a receipt to the person's receipts.json. Returns whether the
 * write landed.
 */
export async function appendPersonReceipt(email: string, receipt: PersonReceipt): Promise<boolean> {
  const text = await readBlobText(email, RECEIPTS_FILE)
  let receipts: PersonReceipt[] = []
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (Array.isArray(parsed)) receipts = parsed as PersonReceipt[]
    } catch {
      receipts = []
    }
  }
  receipts.push(receipt)
  return putBlobText(email, RECEIPTS_FILE, JSON.stringify(receipts, null, 2), 'application/json')
}
