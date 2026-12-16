import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { get, put } from '@vercel/blob'
import { personKeyFromEmail } from '@/lib/person'

/**
 * The ONLY module that ever touches a person's raw API keys.
 *
 * Raw keys live encrypted in people/<personKey>/secrets.json in the
 * person's own Blob home — never inside profile.json, never in a
 * response, never in a log. Encryption is AES-256-GCM under the
 * server-only master key in KEY_ENCRYPTION_SECRET (base64, 32 bytes),
 * with a fresh random IV per save and the GCM auth tag appended to the
 * ciphertext payload.
 *
 * Unlike lib/people.ts, writes here THROW on failure: a key save that
 * did not happen must be an error the person sees, never a silent
 * no-op. Reads degrade to null/false for the chat/brain callers — a
 * key that cannot be read is treated as no key for that one call.
 * Reconciliation is stricter: the profile route clears a display ref
 * only on PROOF the secret is absent, via the tri-state probes below
 * (probePersonKey / probeMcpToken) — a read that cannot be
 * interpreted (store hiccup, unconfigured store, missing master key)
 * proves nothing and must never orphan the stored ciphertext.
 */

export type PersonKeyKind = 'simli' | 'otari' | 'elevenlabs' | 'openai' | 'gemini' | 'anthropic'

/** Storage is not provisioned (Blob token or encryption secret missing). */
export class SecretsNotConfiguredError extends Error {
  constructor() {
    super('Key storage is not set up yet.')
    this.name = 'SecretsNotConfiguredError'
  }
}

/** The store was configured but the write itself failed. */
export class SecretsWriteError extends Error {
  constructor() {
    super('Could not save your key — try again.')
    this.name = 'SecretsWriteError'
  }
}

interface StoredKey {
  ciphertext: string
  iv: string
  savedAt: string
}

interface SecretsFile {
  version: 1
  simli: StoredKey | null
  otari: StoredKey | null
  elevenlabs: StoredKey | null
  openai: StoredKey | null
  gemini: StoredKey | null
  anthropic: StoredKey | null
  /**
   * Per-server MCP tokens, keyed by the slot id derived from the
   * server's URL (see mcpTokenSlot) — a person can save up to 16
   * servers, each with its own token, and no fixed kind list could
   * name them. Files written before this field existed parse with an
   * empty map; the tokens join the same encrypted store, never the
   * profile.
   */
  mcpTokens: Record<string, StoredKey>
}

const EMPTY_SECRETS_FILE: SecretsFile = { version: 1, simli: null, otari: null, elevenlabs: null, openai: null, gemini: null, anthropic: null, mcpTokens: {} }

const SECRETS_FILE = 'secrets.json'
const IV_BYTES = 12
const AUTH_TAG_BYTES = 16

function blobConfigured(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN?.trim())
}

/** The 32-byte master key, or null when unset/malformed. */
function masterKey(): Buffer | null {
  const raw = process.env.KEY_ENCRYPTION_SECRET?.trim()
  if (!raw) return null
  try {
    const key = Buffer.from(raw, 'base64')
    return key.length === 32 ? key : null
  } catch {
    return null
  }
}

function secretsPath(email: string): string {
  return `people/${personKeyFromEmail(email)}/secrets.json`
}

function encryptValue(key: Buffer, plaintext: string): StoredKey {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const payload = Buffer.concat([encrypted, cipher.getAuthTag()])
  return {
    ciphertext: payload.toString('base64'),
    iv: iv.toString('base64'),
    savedAt: new Date().toISOString(),
  }
}

function decryptValue(key: Buffer, stored: StoredKey): string | null {
  try {
    const payload = Buffer.from(stored.ciphertext, 'base64')
    if (payload.length <= AUTH_TAG_BYTES) return null
    const encrypted = payload.subarray(0, payload.length - AUTH_TAG_BYTES)
    const authTag = payload.subarray(payload.length - AUTH_TAG_BYTES)
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(stored.iv, 'base64'))
    decipher.setAuthTag(authTag)
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

/**
 * Parse a secrets file, or return null when the text is not JSON at
 * all. A file that parses but carries malformed entries normalizes
 * those entries to empty slots (the historical behaviour); only a
 * total parse failure is null, because only that proves the read
 * itself cannot be interpreted (see readSecrets below).
 */
function tryParseSecretsFile(text: string): SecretsFile | null {
  let value: Partial<SecretsFile>
  try {
    value = JSON.parse(text) as Partial<SecretsFile>
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return EMPTY_SECRETS_FILE
  const entry = (candidate: unknown): StoredKey | null => {
    if (!candidate || typeof candidate !== 'object') return null
    const item = candidate as Partial<StoredKey>
    if (typeof item.ciphertext !== 'string' || typeof item.iv !== 'string') return null
    return { ciphertext: item.ciphertext, iv: item.iv, savedAt: typeof item.savedAt === 'string' ? item.savedAt : '' }
  }
  const mcpTokens: Record<string, StoredKey> = {}
  if (value.mcpTokens && typeof value.mcpTokens === 'object' && !Array.isArray(value.mcpTokens)) {
    for (const [slot, candidate] of Object.entries(value.mcpTokens)) {
      const stored = entry(candidate)
      if (stored) mcpTokens[slot] = stored
      if (Object.keys(mcpTokens).length >= 32) break
    }
  }
  return {
    version: 1,
    simli: entry(value.simli),
    otari: entry(value.otari),
    elevenlabs: entry(value.elevenlabs),
    openai: entry(value.openai),
    gemini: entry(value.gemini),
    anthropic: entry(value.anthropic),
    mcpTokens,
  }
}

function parseSecretsFile(text: string): SecretsFile {
  return tryParseSecretsFile(text) ?? EMPTY_SECRETS_FILE
}

async function readSecretsFile(email: string): Promise<SecretsFile | null> {
  if (!blobConfigured() || !email) return null
  try {
    const result = await get(secretsPath(email), { access: 'private' })
    if (!result || result.statusCode !== 200 || !result.stream) return null
    return parseSecretsFile(await new Response(result.stream).text())
  } catch {
    return null
  }
}

async function writeSecretsFile(email: string, file: SecretsFile): Promise<void> {
  try {
    await put(secretsPath(email), JSON.stringify(file, null, 2), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    })
  } catch {
    throw new SecretsWriteError()
  }
}

// ---------------------------------------------------------------------------
// Tri-state reads for reconciliation. The boolean readers in this
// module collapse three very different situations into one "no": the
// secret is genuinely not there, the store could not be read at all,
// and the bytes on file no longer decrypt. The profile route's
// reconciliation may only act on the first — so the probes below
// keep the three apart.
// ---------------------------------------------------------------------------

/** What one slot in the secrets store provably holds right now. */
export type SecretSlotState = 'present' | 'absent' | 'undecryptable' | 'unknown'

type SecretsRead =
  | { state: 'ok'; file: SecretsFile }
  | { state: 'absent'; file: null }
  | { state: 'unreadable'; file: null }

/**
 * Read the secrets file with its outcome kept explicit:
 * - `ok` — fetched and parsed (individual slots may be empty);
 * - `absent` — the Blob API resolved null, its one proof the file
 *   does not exist;
 * - `unreadable` — everything else: store unconfigured, the fetch
 *   threw or answered a non-200, the body could not be read, or the
 *   contents did not parse. An unreadable read proves NOTHING about
 *   any slot and must never be treated as absence.
 */
async function readSecrets(email: string): Promise<SecretsRead> {
  if (!blobConfigured() || !email) return { state: 'unreadable', file: null }
  let result: Awaited<ReturnType<typeof get>>
  try {
    result = await get(secretsPath(email), { access: 'private' })
  } catch {
    return { state: 'unreadable', file: null }
  }
  if (result === null) return { state: 'absent', file: null }
  if (result.statusCode !== 200 || !result.stream) return { state: 'unreadable', file: null }
  let text: string
  try {
    text = await new Response(result.stream).text()
  } catch {
    return { state: 'unreadable', file: null }
  }
  const file = tryParseSecretsFile(text)
  if (!file) return { state: 'unreadable', file: null }
  return { state: 'ok', file }
}

/**
 * Whether a usable key of this kind is on file for the person. False
 * when storage is unconfigured, the encryption secret is missing, or no
 * key was saved — callers fall back to house behaviour only on false
 * from THIS check before any key use is attempted.
 */
export async function personHasKey(email: string, kind: PersonKeyKind): Promise<boolean> {
  if (!email || !blobConfigured() || !masterKey()) return false
  const file = await readSecretsFile(email)
  return Boolean(file?.[kind])
}

/**
 * Probe one fixed key slot for reconciliation: 'absent' only when
 * the store provably holds nothing for the kind (the file is missing,
 * or an ok read shows an empty slot); 'unknown' whenever the read
 * cannot be interpreted — including a missing/malformed master key,
 * which says nothing about what is stored; 'undecryptable' when the
 * slot is present on an ok read but the ciphertext no longer opens.
 * Only 'absent' may clear the kind's display ref.
 */
export async function probePersonKey(email: string, kind: PersonKeyKind): Promise<SecretSlotState> {
  const key = masterKey()
  if (!email || !key) return 'unknown'
  const read = await readSecrets(email)
  if (read.state === 'unreadable') return 'unknown'
  if (read.state === 'absent') return 'absent'
  const stored = read.file[kind]
  if (!stored) return 'absent'
  return decryptValue(key, stored) !== null ? 'present' : 'undecryptable'
}

/**
 * The person's decrypted raw key, or null when none is on file or it
 * cannot be decrypted. The result must live only in a local variable
 * for the duration of one upstream call — never in a response, header,
 * error, or log.
 */
export async function getPersonKey(email: string, kind: PersonKeyKind): Promise<string | null> {
  const key = masterKey()
  if (!email || !key) return null
  const file = await readSecretsFile(email)
  const stored = file?.[kind]
  if (!stored) return null
  return decryptValue(key, stored)
}

/**
 * Encrypt and store a raw key. Throws SecretsNotConfiguredError when
 * storage is not provisioned and SecretsWriteError when the write
 * fails — a save that did not happen is always a visible error.
 */
export async function savePersonKey(email: string, kind: PersonKeyKind, rawKey: string): Promise<void> {
  const key = masterKey()
  if (!blobConfigured() || !key) throw new SecretsNotConfiguredError()
  const file = (await readSecretsFile(email)) ?? { ...EMPTY_SECRETS_FILE }
  file[kind] = encryptValue(key, rawKey)
  await writeSecretsFile(email, file)
}

/**
 * Remove a stored key. Throws SecretsNotConfiguredError when Blob is
 * unconfigured and SecretsWriteError when the write fails, so a delete
 * that did not happen is never reported as done. (Clearing needs no
 * encryption key — only the store.)
 */
export async function clearPersonKey(email: string, kind: PersonKeyKind): Promise<void> {
  if (!blobConfigured()) throw new SecretsNotConfiguredError()
  const file = await readSecretsFile(email)
  if (!file || !file[kind]) return
  file[kind] = null
  await writeSecretsFile(email, file)
}

// ---------------------------------------------------------------------------
// Per-server MCP tokens. Some hosted MCP servers (GitHub above all)
// authenticate with a static personal token sent as an Authorization
// bearer instead of an OAuth sign-in. A token belongs to ONE server,
// so it is stored under a slot derived from that server's URL — a
// hash, so the secrets file never carries the URL/token pairing in
// the clear and the slot stays stable across saves. The discipline is
// the key store's: encrypted at rest, masked ref in the profile,
// decrypted only into a local variable for the outbound MCP request,
// never in a response, header echo, error, or log.
// ---------------------------------------------------------------------------

/** Slot key for one server's token inside the secrets file. */
function mcpTokenSlot(url: string): string {
  return createHash('sha256').update(url.trim()).digest('hex').slice(0, 32)
}

/** Whether a token for this server is on file for the person. Mirrors personHasKey's semantics. */
export async function personHasMcpToken(email: string, url: string): Promise<boolean> {
  if (!email || !url || !blobConfigured() || !masterKey()) return false
  const file = await readSecretsFile(email)
  return Boolean(file?.mcpTokens[mcpTokenSlot(url)])
}

/** Probe one server's token slot for reconciliation — probePersonKey's contract, for MCP tokens. */
export async function probeMcpToken(email: string, url: string): Promise<SecretSlotState> {
  const key = masterKey()
  if (!email || !url || !key) return 'unknown'
  const read = await readSecrets(email)
  if (read.state === 'unreadable') return 'unknown'
  if (read.state === 'absent') return 'absent'
  const stored = read.file.mcpTokens[mcpTokenSlot(url)]
  if (!stored) return 'absent'
  return decryptValue(key, stored) !== null ? 'present' : 'undecryptable'
}

/**
 * The decrypted token for one server, or null when none is on file or
 * it cannot be decrypted. Lives only in a local variable for the
 * duration of one MCP connection — never anywhere else.
 */
export async function getMcpToken(email: string, url: string): Promise<string | null> {
  const key = masterKey()
  if (!email || !url || !key) return null
  const file = await readSecretsFile(email)
  const stored = file?.mcpTokens[mcpTokenSlot(url)]
  if (!stored) return null
  return decryptValue(key, stored)
}

/**
 * Encrypt and store one server's token. Throws
 * SecretsNotConfiguredError / SecretsWriteError exactly like
 * savePersonKey — a save that did not happen is a visible error.
 */
export async function saveMcpToken(email: string, url: string, rawToken: string): Promise<void> {
  const key = masterKey()
  if (!blobConfigured() || !key) throw new SecretsNotConfiguredError()
  const file = (await readSecretsFile(email)) ?? { ...EMPTY_SECRETS_FILE }
  // Immutable update: the fallback above can share EMPTY's map.
  file.mcpTokens = { ...file.mcpTokens, [mcpTokenSlot(url)]: encryptValue(key, rawToken) }
  await writeSecretsFile(email, file)
}

/** Remove one server's token. Same throwing contract as clearPersonKey. */
export async function clearMcpToken(email: string, url: string): Promise<void> {
  if (!blobConfigured()) throw new SecretsNotConfiguredError()
  const file = await readSecretsFile(email)
  const slot = mcpTokenSlot(url)
  if (!file || !file.mcpTokens[slot]) return
  const next = { ...file.mcpTokens }
  delete next[slot]
  file.mcpTokens = next
  await writeSecretsFile(email, file)
}
