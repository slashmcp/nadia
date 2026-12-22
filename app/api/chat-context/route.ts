import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { buildChatPromptContext } from '@/lib/chat-prompt'

export const runtime = 'nodejs'

/**
 * Returns the system prompt and chart-grounding context for
 * browser-direct LLM BYOK turns. Accepts NO API key in headers,
 * query, or body — reads only the signed-in session (if any).
 */
export async function GET() {
  const session = await auth()
  const email = session?.user?.email ?? ''
  const rawName = session?.user?.name ?? ''
  const firstName = rawName.replace(/[^A-Za-zÀ-ÿ' -]/g, '').trim().split(' ')[0]?.slice(0, 30)

  try {
    const context = await buildChatPromptContext({
      email,
      firstName,
      mode: 'browser-direct',
      hasTools: false,
      calendarContext: '',
      isSnapshotTurn: false,
    })
    return NextResponse.json(
      {
        systemContent: context.systemContent,
        groundedContextTexts: context.groundedContextTexts,
        signedIn: Boolean(email),
        hasSavedMcpServers: context.savedServers.length > 0,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch {
    return NextResponse.json({ error: 'Nadia’s chat context is not configured.' }, { status: 503 })
  }
}
