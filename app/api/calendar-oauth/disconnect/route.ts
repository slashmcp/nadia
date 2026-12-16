import { auth } from '@/auth'
import { disconnectHouseCalendar, isOwnerEmail } from '@/lib/house-calendar'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * POST /api/calendar-oauth/disconnect — owner-only: drop the stored
 * business-calendar tokens. Nadia goes back to taking messages until
 * the calendar is reconnected.
 */
export async function POST() {
  const session = await auth()
  const email = session?.user?.email
  if (!email) return Response.json({ error: 'Sign in first.' }, { status: 401 })
  if (!isOwnerEmail(email)) {
    return Response.json(
      { error: 'Only the business owner can disconnect the business calendar.' },
      { status: 403 },
    )
  }
  await disconnectHouseCalendar()
  return Response.json({ ok: true })
}
