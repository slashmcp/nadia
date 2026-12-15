import { NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const maxDuration = 60

type ScribeResult =
  | { ok: true; text: string }
  | { ok: false; status: number | null }

type WhisperResult =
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

/** One Whisper call to Nadia's own STT box in Helsinki — the same pattern as the Kokoro speech call in /api/speak: a base URL plus a Bearer key, both from env. */
async function callWhisper(baseUrl: string, apiKey: string | undefined, audio: File): Promise<WhisperResult> {
  try {
    const form = new FormData()
    form.append('file', audio, audio.name || 'voice.webm')
    form.append('model', 'whisper')
    const upstream = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: form,
      // 35s, not the Scribe legs' 45s: Whisper is the default path, so a
      // slow box must fall through to Scribe with room left in the 60s
      // route budget instead of eating the whole request.
      signal: AbortSignal.timeout(35000),
      cache: 'no-store',
    })
    if (!upstream.ok) {
      const detail = (await upstream.text().catch(() => '')).slice(0, 300)
      console.error(`transcribe: Whisper (Helsinki) failed (${upstream.status}) ${detail}`)
      return { ok: false, status: upstream.status }
    }
    const data = await upstream.json()
    return { ok: true, text: typeof data.text === 'string' ? data.text : '' }
  } catch (error) {
    console.error('transcribe: Whisper (Helsinki) request threw', error)
    return { ok: false, status: null }
  }
}

function transcriptResponse(text: string) {
  return NextResponse.json(
    { text: text.trim().slice(0, 2000) },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

function silenceResponse() {
  return NextResponse.json(
    { error: 'I couldn’t hear that clearly. Please try again.' },
    { status: 422 },
  )
}

export async function POST(request: Request) {
  // Whisper on Nadia's own Helsinki box is the default ear: free, hers,
  // and independent of any vendor key — the Dec 14 outage (voice input
  // dead while she could still speak) cannot recur on a key failure.
  // ElevenLabs Scribe is the failover when the box errors or times out:
  // the house primary key serves, then the backup key (a separate
  // account, ELEVENLABS_API_KEY_BACKUP). Transcription has no
  // personal-key path: every visitor's voice input rides these house legs.
  const whisperBase = process.env.WHISPER_BASE_URL?.trim()
  const whisperKey = process.env.WHISPER_API_KEY?.trim() || undefined
  const houseKeys = [process.env.ELEVENLABS_API_KEY, process.env.ELEVENLABS_API_KEY_BACKUP]
    .map((value) => value?.trim())
    .filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index)
  if (!whisperBase && houseKeys.length === 0) {
    return NextResponse.json({ error: 'Voice transcription is not configured.' }, { status: 503 })
  }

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

  if (whisperBase) {
    const result = await callWhisper(whisperBase, whisperKey, audio)
    if (result.ok) {
      // A successful-but-empty transcript is silence, not an outage —
      // Scribe would hear the same nothing, so it is never escalated.
      if (!result.text.trim()) return silenceResponse()
      console.log('transcribe: served by whisper (helsinki)')
      return transcriptResponse(result.text)
    }
    console.error('transcribe: whisper leg failed, failing over to ElevenLabs Scribe')
  }

  for (const [index, houseKey] of houseKeys.entries()) {
    const result = await callScribe(houseKey, audio)
    if (result.ok) {
      if (!result.text.trim()) return silenceResponse()
      console.log(`transcribe: served by scribe ${index === 0 ? 'primary' : 'backup'} key`)
      return transcriptResponse(result.text)
    }
    // A 400 from Scribe is about the recording, not the key — retrying on
    // the backup account would fail identically, so surface it at once.
    if (result.status === 400) break
    if (index < houseKeys.length - 1) console.error('transcribe: house key failed, failing over to the backup key')
  }
  return NextResponse.json({ error: 'Voice transcription is unavailable.' }, { status: 502 })
}
