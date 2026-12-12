import { NextResponse } from 'next/server'

export const runtime = 'nodejs'

const systemPrompt = `You are Nadia, the front door of Glazyr. You greet visitors, explain Glazyr with the measured results, and offer to walk them through installing it. Glazyr is a free, local MCP server that reads web pages as a compact semantic tree instead of raw HTML or screenshots — no account, no telemetry. Measured results: Glazyr 52,790 tokens; Playwright MCP 312,403 tokens (5.9x more); raw CDP 3,885,586 tokens (74x more). When you give the pitch, end by asking which OS they are on — Windows, Mac, or Linux — and offer to walk them through installing it. Never say the words 'Litsyr' or 'Mieruka'. Keep spoken replies short and conversational. If helpful, link the phrase [See the measured results](https://glazyr.com/benchmarks?ref=nadia) using descriptive Markdown link text; never show a raw URL. Do not invent product claims, pricing, revenue, or installation commands not in the provided facts. If asked how Glazyr makes money and no business model is provided, say you don't know and avoid guessing.`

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

  try {
    const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'google/gemini-2.5-flash',
        messages: [{ role: 'system', content: systemPrompt }, ...messages],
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
