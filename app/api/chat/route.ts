import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { getCharter } from '@/lib/charter'
import { ensurePersonHome, getPersonCharterAdditions, getPersonHome, getPersonMemory } from '@/lib/people'

export const runtime = 'nodejs'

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

  let charter: string
  try { charter = getCharter() } catch { return NextResponse.json({ error: 'Nadia’s chat service is not configured.' }, { status: 503 }) }

  // Signed-in visitors get their per-person context: their charter
  // additions and what Nadia remembers about them. Anonymous visitors
  // (and everyone, until the Blob store is provisioned) get neither.
  const email = session?.user?.email ?? ''
  let personContext = ''
  if (email) {
    await ensurePersonHome(email)
    const [profile, memory, charterAdditionsFile] = await Promise.all([
      getPersonHome(email),
      getPersonMemory(email),
      getPersonCharterAdditions(email),
    ])
    const additions = (charterAdditionsFile || profile.charterAdditions).trim()
    const remembered = memory.trim()
    if (additions) personContext += `\n\n## This person's additions to the charter\n${additions}`
    if (remembered) personContext += `\n\n## What you remember about this person\n${remembered}`
  }

  try {
    const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'google/gemini-2.5-flash',
        messages: [{ role: 'system', content: charter + identityNote + personContext }, ...messages],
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
