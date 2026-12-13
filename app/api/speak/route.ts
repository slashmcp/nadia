import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { DEFAULT_PROFILE } from '@/lib/person'
import { ensurePersonHome, getPersonHome } from '@/lib/people'
import { getPersonKey, personHasKey } from '@/lib/secrets'

export const runtime = 'nodejs'
export const maxDuration = 60

type ElevenLabsResult =
  | { ok: true; audio: ArrayBuffer }
  | { ok: false; status: number | null }

/** One ElevenLabs TTS call. The upstream status is kept (never the body) so callers can tell a rejected key from an outage. */
async function callElevenLabs(apiKey: string, voiceId: string, text: string): Promise<ElevenLabsResult> {
  try {
    const upstream = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=pcm_16000`, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'content-type': 'application/json', accept: 'application/octet-stream' },
      // Flash, not multilingual: same voices, a fraction of the time to
      // first audio — voice conversation lives or dies on that latency.
      body: JSON.stringify({ text: text.trim(), model_id: 'eleven_flash_v2_5' }),
      signal: AbortSignal.timeout(45000),
      cache: 'no-store',
    })
    if (!upstream.ok) return { ok: false, status: upstream.status }
    return { ok: true, audio: await upstream.arrayBuffer() }
  } catch {
    return { ok: false, status: null }
  }
}

function audioResponse(audio: ArrayBuffer) {
  return new Response(audio, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(audio.byteLength), 'Cache-Control': 'no-store' } })
}

export async function POST(request: Request) {
  let text: unknown
  try { text = (await request.json()).text } catch { return NextResponse.json({ error: 'Invalid speech request.' }, { status: 400 }) }
  if (typeof text !== 'string' || !text.trim() || text.length > 1800) return NextResponse.json({ error: 'Speech text must be between 1 and 1800 characters.' }, { status: 400 })

  // A signed-in person hears the voice they chose.
  let voiceId = DEFAULT_PROFILE.voiceId
  const session = await auth()
  const email = session?.user?.email
  if (email) {
    await ensurePersonHome(email)
    voiceId = (await getPersonHome(email)).voiceId || voiceId
  }

  if (voiceId.startsWith('kokoro:')) {
    // Kokoro runs on a separate endpoint (it lived in the old stack). Until
    // KOKORO_BASE_URL is set, say so plainly instead of faking the voice.
    const kokoroBase = process.env.KOKORO_BASE_URL
    if (!kokoroBase) return NextResponse.json({ error: 'That voice is not wired up yet — Matilda still works.' }, { status: 503 })
    try {
      const upstream = await fetch(`${kokoroBase.replace(/\/+$/, '')}/v1/audio/speech`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(process.env.KOKORO_API_KEY ? { authorization: `Bearer ${process.env.KOKORO_API_KEY}` } : {}),
        },
        body: JSON.stringify({ model: 'kokoro', voice: voiceId.slice('kokoro:'.length), input: text.trim(), response_format: 'pcm' }),
        signal: AbortSignal.timeout(45000),
        cache: 'no-store',
      })
      if (!upstream.ok) return NextResponse.json({ error: 'Speech generation is unavailable.' }, { status: 502 })
      const audio = await upstream.arrayBuffer()
      return new Response(audio, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(audio.byteLength), 'Cache-Control': 'no-store' } })
    } catch {
      return NextResponse.json({ error: 'Speech generation is unavailable.' }, { status: 502 })
    }
  }

  // A signed-in person with their own ElevenLabs key speaks on their
  // account. A failing personal key NEVER falls back to a house key —
  // the failure is theirs to fix, and the response says so.
  if (email && (await personHasKey(email, 'elevenlabs'))) {
    const personalKey = await getPersonKey(email, 'elevenlabs')
    if (!personalKey) {
      return NextResponse.json(
        { error: 'Your ElevenLabs key didn’t work — check it in Settings.', code: 'personal_key_rejected' },
        { status: 502 },
      )
    }
    const result = await callElevenLabs(personalKey, voiceId, text)
    if (result.ok) return audioResponse(result.audio)
    if (result.status === 401 || result.status === 403) {
      return NextResponse.json(
        { error: 'Your ElevenLabs key didn’t work — check it in Settings.', code: 'personal_key_rejected' },
        { status: 502 },
      )
    }
    return NextResponse.json(
      { error: 'Speech generation is unavailable.', code: 'personal_key_failed' },
      { status: 502 },
    )
  }

  // House keys: the primary serves everyone else, and the backup key
  // (a separate account, set in ELEVENLABS_API_KEY_BACKUP) takes over
  // when the primary fails — a dead primary must never mute Nadia for
  // visitors and judges.
  const houseKeys = [process.env.ELEVENLABS_API_KEY, process.env.ELEVENLABS_API_KEY_BACKUP]
    .map((value) => value?.trim())
    .filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index)
  if (houseKeys.length === 0) return NextResponse.json({ error: 'Speech service is not configured.' }, { status: 503 })

  for (const houseKey of houseKeys) {
    const result = await callElevenLabs(houseKey, voiceId, text)
    if (result.ok) return audioResponse(result.audio)
  }
  return NextResponse.json({ error: 'Speech generation is unavailable.' }, { status: 502 })
}
