import { finishHouseCalendarConnect } from '@/lib/house-calendar'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/calendar-oauth/callback — Google sends the browser back
 * here after Will approves (or declines) the business-calendar
 * connection. Exchanges the code, stores the tokens encrypted under
 * the house identity, and lands him back on the stage with Settings
 * open and the outcome in the URL.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const origin = url.origin
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const providerError = url.searchParams.get('error')
  const land = (outcome: string) =>
    Response.redirect(`${origin}/?settings=1&houseCalendar=${outcome}`, 302)
  if (providerError || !code || !state) return land(providerError ? 'denied' : 'failed')
  const finished = await finishHouseCalendarConnect(state, code)
  if (!finished.ok) return land(finished.reason)
  return land('connected')
}
