import { auth } from '@/auth'
import { SecretsNotConfiguredError } from '@/lib/secrets'
import { isOwnerEmail, startHouseCalendarConnect } from '@/lib/house-calendar'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * POST /api/calendar-oauth/start — begin connecting WILL'S calendar
 * (the business calendar Nadia books appointments into). Owner-only:
 * the signed-in email must be on NADIA_OWNER_EMAILS. Answers the
 * Google authorize URL; the browser goes there, Will approves on
 * Google's own page, and the callback finishes the connection.
 * Nadia never sees his Google password.
 */
export async function POST(request: Request) {
  const session = await auth()
  const email = session?.user?.email
  if (!email) return Response.json({ error: 'Sign in first, then connect the calendar.' }, { status: 401 })
  if (!isOwnerEmail(email)) {
    return Response.json(
      { error: 'Only the business owner can connect the business calendar.' },
      { status: 403 },
    )
  }
  const origin = new URL(request.url).origin
  const redirectUri = `${origin}/api/calendar-oauth/callback`
  try {
    const started = await startHouseCalendarConnect(redirectUri)
    if ('error' in started) return Response.json({ error: started.error }, { status: 422 })
    return Response.json({ authorizeUrl: started.authorizeUrl })
  } catch (reason) {
    if (reason instanceof SecretsNotConfiguredError) {
      return Response.json({ error: 'Key storage is not set up yet.' }, { status: 503 })
    }
    console.error('[calendar-oauth] start failed:', reason instanceof Error ? reason.message : reason)
    return Response.json({ error: 'Could not start that sign-in — try again.' }, { status: 502 })
  }
}
