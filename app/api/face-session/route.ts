import { generateSimliSessionToken } from 'simli-client'
import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { DEFAULT_PROFILE } from '@/lib/person'
import { ensurePersonHome, getPersonHome, recordSimliMintFailure } from '@/lib/people'
import { getPersonKey, personHasKey } from '@/lib/secrets'

export const runtime = 'nodejs'

const SIMLI_TOKEN_URL = 'https://api.simli.ai/compose/token'
const TOKEN_CONFIG = { maxSessionLength: 1800, maxIdleTime: 180 }

/**
 * Mint a session token on the person's own Simli key. This calls the
 * same endpoint generateSimliSessionToken calls, directly, because the
 * library helper throws the upstream error text without its HTTP
 * status — and the status is the only way to tell a rejected key
 * (401/403) from Simli being unreachable. A failing personal key NEVER
 * falls back to the house key: the failure is surfaced, with its code,
 * and recorded so Settings can show a "last check failed" note.
 */
async function mintOnPersonalKey(email: string, apiKey: string, faceId: string) {
  let response: Response
  try {
    response = await fetch(SIMLI_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-simli-api-key': apiKey },
      body: JSON.stringify({ faceId, ...TOKEN_CONFIG }),
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
    })
  } catch {
    await recordSimliMintFailure(email, new Date().toISOString())
    return NextResponse.json(
      { error: 'Simli couldn’t be reached on your key — try again in a moment.', code: 'personal_key_unreachable' },
      { status: 502 },
    )
  }

  if (!response.ok) {
    await recordSimliMintFailure(email, new Date().toISOString())
    if (response.status === 401 || response.status === 403) {
      return NextResponse.json(
        { error: 'Your Simli key didn’t work — check it in Settings.', code: 'personal_key_rejected' },
        { status: 502 },
      )
    }
    return NextResponse.json(
      { error: 'Simli couldn’t be reached on your key — try again in a moment.', code: 'personal_key_unreachable' },
      { status: 502 },
    )
  }

  const data = (await response.json().catch(() => null)) as { session_token?: unknown } | null
  if (typeof data?.session_token !== 'string' || !data.session_token) {
    await recordSimliMintFailure(email, new Date().toISOString())
    return NextResponse.json(
      { error: 'Simli couldn’t be reached on your key — try again in a moment.', code: 'personal_key_unreachable' },
      { status: 502 },
    )
  }

  await recordSimliMintFailure(email, null)
  return NextResponse.json({ session_token: data.session_token }, { headers: { 'Cache-Control': 'no-store, private' } })
}

export async function POST() {
  // A signed-in person gets the face they chose — and, when they have
  // their own Simli key on file, a session minted on THEIR key, so
  // their face never waits on anyone else's. The house key serves
  // everyone else, exactly as before.
  let faceId = DEFAULT_PROFILE.faceId
  const session = await auth()
  const email = session?.user?.email
  if (email) {
    await ensurePersonHome(email)
    faceId = (await getPersonHome(email)).faceId || faceId

    if (await personHasKey(email, 'simli')) {
      const personalKey = await getPersonKey(email, 'simli')
      if (!personalKey) {
        // On file but unreadable (e.g. the encryption secret changed):
        // the key on file cannot work — say so, never fall back.
        await recordSimliMintFailure(email, new Date().toISOString())
        return NextResponse.json(
          { error: 'Your Simli key didn’t work — check it in Settings.', code: 'personal_key_rejected' },
          { status: 502 },
        )
      }
      return mintOnPersonalKey(email, personalKey, faceId)
    }
  }

  const apiKey = process.env.SIMLI_API_KEY
  if (!apiKey) return NextResponse.json({ error: 'Face service is not configured.' }, { status: 503 })

  try {
    const { session_token } = await generateSimliSessionToken({
      apiKey,
      config: {
        faceId,
        ...TOKEN_CONFIG,
      },
    })
    return NextResponse.json({ session_token }, { headers: { 'Cache-Control': 'no-store, private' } })
  } catch {
    return NextResponse.json({ error: 'Face session could not be started.' }, { status: 502 })
  }
}
