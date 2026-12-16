/**
 * Front-desk notifications to Will (lib/notify.ts).
 *
 * After every booking Nadia makes in his calendar, and after every
 * message a visitor leaves for him, she emails him a concise summary.
 * The codebase had no mail facility before this module (checked:
 * no resend/nodemailer/sendgrid/sendMail anywhere); the project's
 * stack already includes Will's Resend account (the verified sending
 * domain is automationalien.com), so this is a plain Resend HTTP API
 * call — no new dependency.
 *
 * Env: RESEND_API_KEY (required for a real send; set in Vercel),
 * BOOKING_NOTIFY_TO (default will@glazyr.com), BOOKING_NOTIFY_FROM
 * (default "Nadia <nadia@automationalien.com>" — the domain must be
 * verified in the Resend account).
 *
 * Never throws: a booking must not fail because the notification
 * did. Callers get { sent, reason } and the tool result tells Nadia
 * plainly whether the email went out, so she never claims a send
 * that did not happen.
 */

export interface NotifyResult {
  sent: boolean
  id?: string
  reason?: string
}

export interface BookingSummary {
  visitorName: string
  contact?: string
  topic: string
  /** Human line for when it is booked, e.g. "Tuesday, December 22 at 2:00 PM (America/Chicago)". */
  whenLabel?: string
  /** Raw ISO start from the calendar tool, if whenLabel is absent. */
  startTime?: string
  endTime?: string
  timeZone?: string
  eventSummary?: string
}

const RESEND_URL = 'https://api.resend.com/emails'

function notifyTo(): string {
  return process.env.BOOKING_NOTIFY_TO?.trim() || 'will@glazyr.com'
}

function notifyFrom(): string {
  return process.env.BOOKING_NOTIFY_FROM?.trim() || 'Nadia <nadia@automationalien.com>'
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

async function sendEmail(subject: string, lines: string[], replyTo?: string): Promise<NotifyResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim()
  if (!apiKey) {
    console.error('[notify] RESEND_API_KEY is not configured — notification NOT sent:', subject)
    return { sent: false, reason: 'not-configured' }
  }
  const payload: Record<string, unknown> = {
    from: notifyFrom(),
    to: [notifyTo()],
    subject,
    text: lines.join('\n'),
    html: `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5">${lines
      .map((line) => `<p style="margin:0 0 8px">${escapeHtml(line) || '&nbsp;'}</p>`)
      .join('')}</div>`,
  }
  // If the visitor left an email address, Will can reply straight to them.
  if (replyTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo)) payload.reply_to = replyTo
  try {
    const response = await fetch(RESEND_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    })
    const text = await response.text()
    if (!response.ok) {
      console.error('[notify] Resend rejected the notification:', response.status, text.slice(0, 300))
      return { sent: false, reason: `resend-${response.status}` }
    }
    let id: string | undefined
    try {
      id = (JSON.parse(text) as { id?: string }).id
    } catch {
      // A 200 without a parseable id still counts as sent.
    }
    console.log('[notify] notification sent:', subject, id ?? '')
    return { sent: true, id }
  } catch (reason) {
    console.error('[notify] notification send failed:', reason instanceof Error ? reason.message : reason)
    return { sent: false, reason: 'send-failed' }
  }
}

/** The booking summary email — fired server-side after a successful create_event. */
export async function notifyBooking(summary: BookingSummary): Promise<NotifyResult> {
  const when = summary.whenLabel || summary.startTime || 'time to be confirmed'
  const subject = `Nadia booking: ${summary.visitorName} — ${summary.topic} (${when})`
  const lines = [
    `Nadia booked an appointment in your calendar.`,
    ``,
    `Visitor: ${summary.visitorName}`,
    summary.contact ? `Contact: ${summary.contact}` : `Contact: not given`,
    `Topic: ${summary.topic}`,
    `When: ${when}${summary.timeZone ? ` (${summary.timeZone})` : ''}`,
    summary.eventSummary ? `Calendar event: ${summary.eventSummary}` : '',
    ``,
    `Booked by Nadia, the Automation Alien front desk.`,
  ].filter((line, index, all) => line !== '' || all[index - 1] !== '')
  return sendEmail(subject, lines, summary.contact)
}

/** The message email — a visitor who could not (or did not want to) book. */
export async function notifyMessage(message: { name: string; contact?: string; topic: string }): Promise<NotifyResult> {
  const subject = `Nadia message: ${message.name} — ${message.topic}`
  const lines = [
    `A visitor left you a message through Nadia (no appointment booked).`,
    ``,
    `Name: ${message.name}`,
    message.contact ? `Contact: ${message.contact}` : `Contact: not given`,
    `Topic: ${message.topic}`,
    ``,
    `Taken by Nadia, the Automation Alien front desk.`,
  ]
  return sendEmail(subject, lines, message.contact)
}
