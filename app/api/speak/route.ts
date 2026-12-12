import { NextResponse } from 'next/server'
import { DEFAULT_PROFILE } from '@/lib/person'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(request: Request) {
  const apiKey = process.env.ELEVENLABS_API_KEY
  if (!apiKey) return NextResponse.json({ error: 'Speech service is not configured.' }, { status: 503 })
  let text: unknown
  try { text = (await request.json()).text } catch { return NextResponse.json({ error: 'Invalid speech request.' }, { status: 400 }) }
  if (typeof text !== 'string' || !text.trim() || text.length > 1800) return NextResponse.json({ error: 'Speech text must be between 1 and 1800 characters.' }, { status: 400 })

  try {
    const upstream = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${DEFAULT_PROFILE.voiceId}?output_format=pcm_16000`, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'content-type': 'application/json', accept: 'application/octet-stream' },
      body: JSON.stringify({ text: text.trim(), model_id: 'eleven_multilingual_v2' }),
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
