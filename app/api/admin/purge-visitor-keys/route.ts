import { createHmac, timingSafeEqual } from 'node:crypto'
import { del, get, list, put } from '@vercel/blob'
import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { isOwnerEmail } from '@/lib/house-calendar'
import { DEFAULT_PROFILE } from '@/lib/person'
import { VOICE_IDS } from '@/lib/profile-options'

export const runtime = 'nodejs'
export const maxDuration = 60
export const dynamic = 'force-dynamic'

const PURGE_PROOF_MESSAGE = 'nadia-one-shot-visitor-key-purge-2026-12-21'
const PERSONAL_SECRET_SLOTS = ['simli', 'otari', 'elevenlabs', 'openai', 'gemini', 'anthropic'] as const
const PERSONAL_PROFILE_FIELDS = [
  'simliKeyRef',
  'otariKeyRef',
  'elevenlabsKeyRef',
  'openaiKeyRef',
  'geminiKeyRef',
  'anthropicKeyRef',
  'brainPreference',
] as const

function hasValidHmacProof(request: Request): boolean {
  const secret = process.env.KEY_ENCRYPTION_SECRET?.trim()
  const provided = request.headers.get('x-purge-proof')?.trim()
  if (!secret || !provided || !/^[0-9a-f]{64}$/i.test(provided)) return false
  const expectedHex = createHmac('sha256', secret).update(PURGE_PROOF_MESSAGE).digest('hex')
  const expectedBuf = Buffer.from(expectedHex, 'hex')
  const providedBuf = Buffer.from(provided, 'hex')
  if (expectedBuf.length !== providedBuf.length) return false
  return timingSafeEqual(expectedBuf, providedBuf)
}

function isNonEmptyObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * TEMPORARY one-shot owner-authenticated purge endpoint.
 * Strips ONLY the 6 personal-key slots from people/<key>/secrets.json,
 * the legacy *KeyRef/brainPreference fields (+ non-house voiceId) from
 * people/<key>/profile.json, and lastMintFailedAt from
 * people/<key>/usage.json — preserving mcpTokens, mcpOAuth,
 * mcpOAuthPending, and the house calendar connection untouched.
 *
 * Returns counts only — never secrets, emails, or personKeys.
 * Deleted in the follow-up commit in the same deploy cycle.
 */
export async function POST(request: Request) {
  const session = await auth()
  const authorized = isOwnerEmail(session?.user?.email) || hasValidHmacProof(request)
  if (!authorized) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN?.trim()) {
    return NextResponse.json({ error: 'Blob storage is not configured.' }, { status: 503 })
  }

  const personalSlotsRemovedByKind: Record<string, number> = {
    simli: 0,
    otari: 0,
    elevenlabs: 0,
    openai: 0,
    gemini: 0,
    anthropic: 0,
  }
  const keyRefsRemovedByField: Record<string, number> = {
    simliKeyRef: 0,
    otariKeyRef: 0,
    elevenlabsKeyRef: 0,
    openaiKeyRef: 0,
    geminiKeyRef: 0,
    anthropicKeyRef: 0,
    brainPreference: 0,
  }

  let secretsScanned = 0
  let secretsDeletedEmpty = 0
  let secretsRewrittenStripped = 0
  let preservedMcpTokenCount = 0
  let preservedMcpOAuthCount = 0
  let preservedMcpOAuthPendingCount = 0
  let profilesScanned = 0
  let profilesCleaned = 0
  let customVoicesReset = 0
  let usageScanned = 0
  let usageCleaned = 0
  const errors: string[] = []

  let cursor: string | undefined
  do {
    const page = await list({ prefix: 'people/', limit: 1000, ...(cursor ? { cursor } : {}) })
    for (const blob of page.blobs) {
      if (blob.pathname.endsWith('/secrets.json')) {
        secretsScanned += 1
        try {
          const fetched = await get(blob.pathname, { access: 'private' })
          if (!fetched || fetched.statusCode !== 200 || !fetched.stream) continue
          const raw = await new Response(fetched.stream).text()
          let parsed: unknown
          try {
            parsed = JSON.parse(raw)
          } catch {
            errors.push('unparseable secrets.json skipped')
            continue
          }
          if (!isNonEmptyObject(parsed)) {
            errors.push('non-object secrets.json skipped')
            continue
          }
          const mcpTokens = isNonEmptyObject(parsed.mcpTokens) ? parsed.mcpTokens : {}
          const mcpOAuth = isNonEmptyObject(parsed.mcpOAuth) ? parsed.mcpOAuth : {}
          const mcpOAuthPending = isNonEmptyObject(parsed.mcpOAuthPending) ? parsed.mcpOAuthPending : {}
          const tokenCount = Object.keys(mcpTokens).length
          const oauthCount = Object.keys(mcpOAuth).length
          const pendingCount = Object.keys(mcpOAuthPending).length
          preservedMcpTokenCount += tokenCount
          preservedMcpOAuthCount += oauthCount
          preservedMcpOAuthPendingCount += pendingCount

          let hadAnyPersonalSlotKey = false
          for (const slot of PERSONAL_SECRET_SLOTS) {
            if (Object.prototype.hasOwnProperty.call(parsed, slot)) {
              hadAnyPersonalSlotKey = true
              if (parsed[slot] !== null && parsed[slot] !== undefined) {
                personalSlotsRemovedByKind[slot] += 1
              }
            }
          }

          if (tokenCount === 0 && oauthCount === 0 && pendingCount === 0) {
            if (hadAnyPersonalSlotKey) {
              await del(blob.url)
              secretsDeletedEmpty += 1
            }
          } else if (hadAnyPersonalSlotKey) {
            const cleaned = {
              version: 1,
              mcpTokens,
              mcpOAuth,
              mcpOAuthPending,
            }
            await put(blob.pathname, JSON.stringify(cleaned, null, 2), {
              access: 'private',
              addRandomSuffix: false,
              allowOverwrite: true,
              contentType: 'application/json',
            })
            secretsRewrittenStripped += 1
          }
        } catch (reason) {
          errors.push(`secrets error: ${reason instanceof Error ? reason.message : 'unknown'}`)
        }
      } else if (blob.pathname.endsWith('/profile.json')) {
        profilesScanned += 1
        try {
          const fetched = await get(blob.pathname, { access: 'private' })
          if (!fetched || fetched.statusCode !== 200 || !fetched.stream) continue
          const raw = await new Response(fetched.stream).text()
          let parsed: unknown
          try {
            parsed = JSON.parse(raw)
          } catch {
            errors.push('unparseable profile.json skipped')
            continue
          }
          if (!isNonEmptyObject(parsed)) {
            errors.push('non-object profile.json skipped')
            continue
          }
          let dirty = false
          for (const field of PERSONAL_PROFILE_FIELDS) {
            if (Object.prototype.hasOwnProperty.call(parsed, field)) {
              if (parsed[field] !== null && parsed[field] !== undefined) {
                keyRefsRemovedByField[field] += 1
              }
              delete parsed[field]
              dirty = true
            }
          }
          if (typeof parsed.voiceId === 'string' && !VOICE_IDS.includes(parsed.voiceId)) {
            parsed.voiceId = DEFAULT_PROFILE.voiceId
            customVoicesReset += 1
            dirty = true
          }
          if (dirty) {
            await put(blob.pathname, JSON.stringify(parsed, null, 2), {
              access: 'private',
              addRandomSuffix: false,
              allowOverwrite: true,
              contentType: 'application/json',
            })
            profilesCleaned += 1
          }
        } catch (reason) {
          errors.push(`profile error: ${reason instanceof Error ? reason.message : 'unknown'}`)
        }
      } else if (blob.pathname.endsWith('/usage.json')) {
        usageScanned += 1
        try {
          const fetched = await get(blob.pathname, { access: 'private' })
          if (!fetched || fetched.statusCode !== 200 || !fetched.stream) continue
          const raw = await new Response(fetched.stream).text()
          let parsed: unknown
          try {
            parsed = JSON.parse(raw)
          } catch {
            errors.push('unparseable usage.json skipped')
            continue
          }
          if (!isNonEmptyObject(parsed)) {
            errors.push('non-object usage.json skipped')
            continue
          }
          if (Object.prototype.hasOwnProperty.call(parsed, 'lastMintFailedAt')) {
            delete parsed.lastMintFailedAt
            await put(blob.pathname, JSON.stringify(parsed, null, 2), {
              access: 'private',
              addRandomSuffix: false,
              allowOverwrite: true,
              contentType: 'application/json',
            })
            usageCleaned += 1
          }
        } catch (reason) {
          errors.push(`usage error: ${reason instanceof Error ? reason.message : 'unknown'}`)
        }
      }
    }
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)

  return NextResponse.json(
    {
      secretsScanned,
      secretsDeletedEmpty,
      secretsRewrittenStripped,
      personalSlotsRemovedByKind,
      preservedMcpTokenCount,
      preservedMcpOAuthCount,
      preservedMcpOAuthPendingCount,
      profilesScanned,
      profilesCleaned,
      keyRefsRemovedByField,
      customVoicesReset,
      usageScanned,
      usageCleaned,
      errors,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
