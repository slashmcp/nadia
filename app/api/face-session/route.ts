import { generateSimliSessionToken } from 'simli-client'
import { NextResponse } from 'next/server'
import { DEFAULT_PROFILE } from '@/lib/person'

export const runtime = 'nodejs'

export async function POST() {
  const apiKey = process.env.SIMLI_API_KEY
  if (!apiKey) return NextResponse.json({ error: 'Face service is not configured.' }, { status: 503 })

  try {
    const { session_token } = await generateSimliSessionToken({
      apiKey,
      config: {
        faceId: DEFAULT_PROFILE.faceId,
        maxSessionLength: 1800,
        maxIdleTime: 180,
      },
    })
    return NextResponse.json({ session_token }, { headers: { 'Cache-Control': 'no-store, private' } })
  } catch {
    return NextResponse.json({ error: 'Face session could not be started.' }, { status: 502 })
  }
}
