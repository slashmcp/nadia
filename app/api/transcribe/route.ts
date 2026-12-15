import { NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const maxDuration = 60

type ScribeResult =
  | { ok: true; text: string }
  | { ok: false; status: number | null }

/** One ElevenLabs Scribe call. The upstream status (and a trimmed error detail) is logged server-side so a rejected key can be told apart from a bad recording or an outage — the old route swallowed both into a bare 502 and left nothing to diagnose. */
async function callScribe(apiKey: string, audio: File): Promise<ScribeResult> {
  try {
    const form = new FormData()
    form.append('file', audio, audio.name || 'voice.webm')
    form.append('model_id', 'scribe_v1')
    form.append('tag_audio_events', 'false')
    const upstream = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
      method: 'POST',
      headers: { 'xi-api-key': apiKey },
      body: form,
      signal: AbortSignal.timeout(45000),
      cache: 'no-store',
    })
    if (!upstream.ok) {
      const detail = (await upstream.text().catch(() => '')).slice(0, 300)
      console.error(`transcribe: ElevenLabs Scribe failed (${upstream.status}) ${detail}`)
      return { ok: false, status: upstream.status }
    }
    const data = await upstream.json()
    return { ok: true, text: typeof data.text === 'string' ? data.text : '' }
  } catch (error) {
    console.error('transcribe: ElevenLabs Scribe request threw', error)
    return { ok: false, status: null }
  }
}

export async function POST(request: Request) {
  // House keys, with the same failover /api/speak has: the primary serves,
  // and the backup key (a separate account, set in
  // ELEVENLABS_API_KEY_BACKUP) takes over when the primary fails — a dead
  // primary must never deafen Nadia while she can still speak.
  // Transcription has no personal-key path: every visitor's voice input
  // rides the house keys.
  const houseKeys = [process.env.ELEVENLABS_API_KEY, process.env.ELEVENLABS_API_KEY_BACKUP]
    .map((value) => value?.trim())
    .filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index)
  if (houseKeys.length === 0) return NextResponse.json({ error: 'Voice transcription is not configured.' }, { status: 503 })

  let audio: FormDataEntryValue | null
  try {
    const incoming = await request.formData()
    audio = incoming.get('audio')
  } catch {
    return NextResponse.json({ error: 'Please record a shorter voice message and try again.' }, { status: 400 })
  }
  if (!(audio instanceof File) || audio.size === 0 || audio.size > 12 * 1024 * 1024) {
    return NextResponse.json({ error: 'Please record a shorter voice message and try again.' }, { status: 400 })
  }

  for (const [index, houseKey] of houseKeys.entries()) {
    const result = await callScribe(houseKey, audio)
    if (result.ok) {
      if (!result.text.trim()) return NextResponse.json({ error: 'I couldn’t hear that clearly. Please try again.' }, { status: 422 })
      return NextResponse.json({ text: result.text.trim().slice(0, 2000) }, { headers: { 'Cache-Control': 'no-store' } })
    }
    // A 400 from Scribe is about the recording, not the key — retrying on
    // the backup account would fail identically, so surface it at once.
    if (result.status === 400) break
    if (index < houseKeys.length - 1) console.error('transcribe: house key failed, failing over to the backup key')
  }
  return NextResponse.json({ error: 'Voice transcription is unavailable.' }, { status: 502 })
}
