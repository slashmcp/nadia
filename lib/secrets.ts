import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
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
 * no-op. Reads degrade to null/false instead — a key that cannot be
 * read is treated as no key, and the profile route reconciles the
 * display ref away (see app/api/profile/route.ts).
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
}

const EMPTY_SECRETS_FILE: SecretsFile = { version: 1, simli: null, otari: null, elevenlabs: null, openai: null, gemini: null, anthropic: null }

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

function parseSecretsFile(text: string): SecretsFile {
  try {
    const value = JSON.parse(text) as Partial<SecretsFile>
    if (!value || typeof value !== 'object') return EMPTY_SECRETS_FILE
    const entry = (candidate: unknown): StoredKey | null => {
      if (!candidate || typeof candidate !== 'object') return null
      const item = candidate as Partial<StoredKey>
      if (typeof item.ciphertext !== 'string' || typeof item.iv !== 'string') return null
      return { ciphertext: item.ciphertext, iv: item.iv, savedAt: typeof item.savedAt === 'string' ? item.savedAt : '' }
    }
    return {
      version: 1,
      simli: entry(value.simli),
      otari: entry(value.otari),
      elevenlabs: entry(value.elevenlabs),
      openai: entry(value.openai),
      gemini: entry(value.gemini),
      anthropic: entry(value.anthropic),
    }
  } catch {
    return EMPTY_SECRETS_FILE
  }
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
