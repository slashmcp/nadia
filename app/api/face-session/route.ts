import { generateSimliSessionToken } from 'simli-client'
import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { DEFAULT_PROFILE } from '@/lib/person'
import { ensurePersonHome, getPersonHome } from '@/lib/people'

export const runtime = 'nodejs'

const TOKEN_CONFIG = { maxSessionLength: 1800, maxIdleTime: 180 }

export async function POST() {
  // All face sessions are minted on the house Simli key; signed-in
  // visitors still get the house face they chose in Settings.
  let faceId = DEFAULT_PROFILE.faceId
  const session = await auth()
  const email = session?.user?.email
  if (email) {
    await ensurePersonHome(email)
    faceId = (await getPersonHome(email)).faceId || faceId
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
