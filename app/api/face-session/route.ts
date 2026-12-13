import { generateSimliSessionToken } from 'simli-client'
import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { DEFAULT_PROFILE } from '@/lib/person'
import { ensurePersonHome, getPersonHome } from '@/lib/people'

export const runtime = 'nodejs'

export async function POST() {
  const apiKey = process.env.SIMLI_API_KEY
  if (!apiKey) return NextResponse.json({ error: 'Face service is not configured.' }, { status: 503 })

  // A signed-in person gets the face they chose. The session token is still
  // minted on the house Simli key until per-person keys land (secrets step);
  // the face choice is theirs today.
  let faceId = DEFAULT_PROFILE.faceId
  const session = await auth()
  const email = session?.user?.email
  if (email) {
    await ensurePersonHome(email)
    faceId = (await getPersonHome(email)).faceId || faceId
  }

  try {
    const { session_token } = await generateSimliSessionToken({
      apiKey,
      config: {
        faceId,
        maxSessionLength: 1800,
        maxIdleTime: 180,
      },
    })
    return NextResponse.json({ session_token }, { headers: { 'Cache-Control': 'no-store, private' } })
  } catch {
    return NextResponse.json({ error: 'Face session could not be started.' }, { status: 502 })
  }
}
