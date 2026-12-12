import { NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(request: Request) {
  const apiKey = process.env.ELEVENLABS_API_KEY
  if (!apiKey) return NextResponse.json({ error: 'Voice transcription is not configured.' }, { status: 503 })

  try {
    const incoming = await request.formData()
    const audio = incoming.get('audio')
    if (!(audio instanceof File) || audio.size === 0 || audio.size > 12 * 1024 * 1024) {
      return NextResponse.json({ error: 'Please record a shorter voice message and try again.' }, { status: 400 })
    }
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
    if (!upstream.ok) return NextResponse.json({ error: 'Voice transcription is unavailable.' }, { status: 502 })
    const data = await upstream.json()
    if (typeof data.text !== 'string' || !data.text.trim()) return NextResponse.json({ error: 'I couldn’t hear that clearly. Please try again.' }, { status: 422 })
    return NextResponse.json({ text: data.text.trim().slice(0, 2000) }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ error: 'Voice transcription is unavailable.' }, { status: 502 })
  }
}
