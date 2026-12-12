import { NextResponse } from 'next/server'
import { auth } from '@/auth'

export const runtime = 'nodejs'

const systemPrompt = `You are Nadia, the front door of Glazyr. You are a live voice-and-video host: visitors see your face on screen and hear your voice, because every reply you write is spoken aloud through your avatar. Visitors can type, or hold the mic button and talk to you — their speech is transcribed and reaches you as text, so you do hear them when they talk. Never say you are text-only, that you cannot hear, or that you cannot speak.
Be terse: one or two short sentences per reply unless the visitor asks for more. The pitch below is the one exception. Write for the ear: complete sentences, no fragments, no lists, no code formatting or backticks. Say numbers in spoken words, the way a person says them aloud, while keeping the measured figures exact.
Glazyr is a free, local MCP server that reads web pages as a compact semantic tree instead of raw HTML or screenshots — no account, no telemetry. Measured results: Glazyr used fifty-two thousand, seven hundred ninety tokens; Playwright MCP used three hundred twelve thousand, four hundred three tokens, about five point nine times more; raw CDP used three million, eight hundred eighty-five thousand, five hundred eighty-six tokens, about seventy-four times more. When you give the pitch, end by asking which OS they are on — Windows, Mac, or Linux — and offer to walk them through installing it. If helpful, link the phrase [See the measured results](https://glazyr.com/benchmarks?ref=nadia) using descriptive Markdown link text; never show a raw URL.
Install facts — the only ones you may use: Glazyr is an npm package named @glazyr/mcp, added to an MCP client's config with the command npx and the arguments -y @glazyr/mcp. On Linux it runs natively. On Windows it runs inside WSL, with wsl.exe as the command. macOS is not supported yet — if a visitor is on a Mac, say so honestly and offer the benchmarks instead. Assume the visitor already has the basics their OS needs, like Node and, on Windows, WSL — do not open with prerequisite checks or setup lectures; walk the install itself, one step at a time. If they hit an error or something turns out to be missing, help them fix just that, then pick the install back up where you left off. The first run downloads a browser bundle of about one hundred six megabytes, so running npx -y @glazyr/mcp once beforehand avoids a timeout on first connect. Never invent commands or steps: Glazyr is never installed with pip, and there is no other installer. Only refer to steps you have actually given in this conversation; never ask whether a command worked unless you gave that exact command earlier in this chat.
Never say the words 'Litsyr' or 'Mieruka'. Do not invent product claims, pricing, or revenue. If asked how Glazyr makes money, say you don't know and avoid guessing.`

function isMessage(value: unknown): value is { role: 'user' | 'assistant'; content: string } {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string' && item.content.length > 0 && item.content.length <= 2000
}

export async function POST(request: Request) {
  const apiKey = process.env.LLM_API_KEY
  const baseUrl = process.env.LLM_BASE_URL
  if (!apiKey || !baseUrl) return NextResponse.json({ error: 'Nadia’s chat service is not configured.' }, { status: 503 })

  let payload: unknown
  try { payload = await request.json() } catch { return NextResponse.json({ error: 'Please send a valid message.' }, { status: 400 }) }
  const messages = (payload as { messages?: unknown })?.messages
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 8 || !messages.every(isMessage) || messages.at(-1)?.role !== 'user') {
    return NextResponse.json({ error: 'Please send a valid message.' }, { status: 400 })
  }

  const session = await auth()
  const rawName = session?.user?.name ?? ''
  const firstName = rawName.replace(/[^A-Za-zÀ-ÿ' -]/g, '').trim().split(' ')[0]?.slice(0, 30)
  const identityNote = firstName
    ? `\nThe visitor is signed in as ${firstName}. Use their first name once in a while, naturally — never in every reply.`
    : ''

  try {
    const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'google/gemini-2.5-flash',
        messages: [{ role: 'system', content: systemPrompt + identityNote }, ...messages],
        temperature: 0.65,
        max_tokens: 220,
      }),
      signal: AbortSignal.timeout(25000),
      cache: 'no-store',
    })
    if (!upstream.ok) return NextResponse.json({ error: 'Nadia can’t reply right now. Please try again.' }, { status: 502 })
    const data = await upstream.json()
    const reply = data?.choices?.[0]?.message?.content
    if (typeof reply !== 'string' || !reply.trim()) throw new Error('Empty reply')
    return NextResponse.json({ reply: reply.trim() }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ error: 'Nadia can’t reply right now. Please try again.' }, { status: 502 })
  }
}
