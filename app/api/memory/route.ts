import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { appendPersonMemory, appendPersonReceipt, ensurePersonHome } from '@/lib/people'

export const runtime = 'nodejs'

// ---------------------------------------------------------------------------
// The write half of the memory flow (charter: memory is proposed, never
// silent). Nadia proposes a fact in chat; the person approves it on the
// stage; only then does this route write it — to memory.md, with a
// receipt in receipts.json recording the exact text and who approved.
// Declines never reach this route and leave no trace.
// ---------------------------------------------------------------------------

const MAX_MEMORY_LENGTH = 1000

export async function POST(request: Request) {
  const session = await auth()
  const email = session?.user?.email
  if (!email) return NextResponse.json({ error: 'Sign in to let Nadia remember things.' }, { status: 401 })

  let payload: unknown
  try { payload = await request.json() } catch { return NextResponse.json({ error: 'Please send a valid memory.' }, { status: 400 }) }
  const text = (payload as { text?: unknown })?.text
  if (typeof text !== 'string' || !text.trim() || text.trim().length > MAX_MEMORY_LENGTH) {
    return NextResponse.json({ error: 'Please send a valid memory.' }, { status: 400 })
  }
  const fact = text.trim()

  if (!process.env.BLOB_READ_WRITE_TOKEN?.trim()) {
    return NextResponse.json({ error: 'Memory is not set up yet.' }, { status: 503 })
  }

  await ensurePersonHome(email)
  const written = await appendPersonMemory(email, fact)
  if (!written) return NextResponse.json({ error: 'Could not save that memory — try again.' }, { status: 502 })

  const receiptWritten = await appendPersonReceipt(email, {
    type: 'memory_write',
    at: new Date().toISOString(),
    text: fact,
    approvedBy: email,
  })
  if (!receiptWritten) return NextResponse.json({ error: 'Could not save that memory — try again.' }, { status: 502 })

  return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } })
}
