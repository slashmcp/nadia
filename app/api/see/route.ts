import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { FREE_TIER_HOUSE_REPLIES_PER_MONTH, getPersonHome, getPersonUsage } from '@/lib/people'
import { getPersonKey, personHasKey } from '@/lib/secrets'
import { PERSONAL_LLM_PROVIDERS } from '@/lib/llm-providers'

export const runtime = 'nodejs'
export const maxDuration = 60

// ---------------------------------------------------------------------------
// "Show Nadia" — the snapshot broker. The stage sends ONE deliberate
// camera frame; this route hands that single frame to a vision model
// and returns a TEXT description, which the stage then puts into the
// chat turn as context. The photo itself is never stored — not in a
// profile, not in memory, not in a log: the image lives only in this
// request's local variables, the description is the only thing that
// leaves, and even that is never written down here. Nadia answers from
// the description, and the chat route's snapshot instructions keep her
// honest about that: she saw a description, not the photo.
// ---------------------------------------------------------------------------

const IMAGE_PATTERN = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=\s]+$/
const MAX_IMAGE_CHARS = 4_400_000
const MAX_DESCRIPTION_CHARS = 1200

const VISION_PROMPT = 'Describe this photo factually in two to four sentences, for someone who cannot see it. Name the main objects, the setting, and any colors that matter. Quote any visible text exactly, word for word, inside quotation marks. If a person appears, describe only their clothing, posture, and general appearance — never guess who they are. If a QR code or barcode is present, say that one is present but do not try to read it. Do not speculate beyond what is visible.'

// Snapshot throttle: ~12 per minute per visitor, the old voice
// broker's budget. In-memory per instance, best-effort by design —
// the same posture as the chat route's tool registry cache. A warm
// instance enforces it; a cold one starts a fresh window.
const THROTTLE_LIMIT = 12
const THROTTLE_WINDOW_MS = 60_000
const throttleBuckets = new Map<string, number[]>()

function throttled(visitorKey: string): boolean {
  const now = Date.now()
  const recent = (throttleBuckets.get(visitorKey) ?? []).filter((at) => now - at < THROTTLE_WINDOW_MS)
  recent.push(now)
  throttleBuckets.set(visitorKey, recent)
  if (throttleBuckets.size > 512) {
    for (const [key, stamps] of throttleBuckets) {
      if (!stamps.length || now - stamps[stamps.length - 1] >= THROTTLE_WINDOW_MS) throttleBuckets.delete(key)
    }
  }
  return recent.length > THROTTLE_LIMIT
}

/**
 * One way of paying for a look. The personal-provider entries come
 * from the shared table in lib/llm-providers.ts — the same table the
 * chat route resolves through and the profile route validates
 * against — so a retired personal model is repaired in exactly one
 * place for both routes.
 */
interface VisionAttempt {
  baseUrl: string
  key: string
  model: string
  pathLabel: string
  /** The Settings label ('OpenAI', 'Otari', …) for error messages. */
  label: string
  personal: boolean
  temperature?: number
  tokenLimitField: 'max_tokens' | 'max_completion_tokens'
  reasoningEffort?: string
}

type VisionResult = { ok: true; description: string } | { ok: false; status: number | null }

/** One vision call on an OpenAI-compatible chat endpoint. The upstream status is logged (never the key, never the image) so a rejected key can be told apart from a model that refuses image input. */
async function callVision(attempt: VisionAttempt, image: string): Promise<VisionResult> {
  const { pathLabel } = attempt
  try {
    const upstream = await fetch(`${attempt.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${attempt.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: attempt.model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: VISION_PROMPT },
            { type: 'image_url', image_url: { url: image } },
          ],
        }],
        ...(attempt.temperature !== undefined ? { temperature: attempt.temperature } : {}),
        ...(attempt.reasoningEffort ? { reasoning_effort: attempt.reasoningEffort } : {}),
        [attempt.tokenLimitField]: 400,
      }),
      signal: AbortSignal.timeout(45000),
      cache: 'no-store',
    })
    if (!upstream.ok) {
      const detail = (await upstream.text().catch(() => '')).slice(0, 300)
      console.error(`see: vision call failed on ${pathLabel} (${upstream.status}) ${detail}`)
      return { ok: false, status: upstream.status }
    }
    const data = (await upstream.json().catch(() => null)) as {
      choices?: { message?: { content?: unknown } }[]
    } | null
    const content = data?.choices?.[0]?.message?.content
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((part) => {
            const item = part as { type?: unknown; text?: unknown }
            return item?.type === 'text' && typeof item.text === 'string' ? item.text : ''
          }).join(' ')
        : ''
    const description = text.trim().slice(0, MAX_DESCRIPTION_CHARS)
    if (!description) {
      console.error(`see: vision call on ${pathLabel} returned no description`)
      return { ok: false, status: null }
    }
    console.log(`see: served by ${pathLabel}`)
    return { ok: true, description }
  } catch (error) {
    console.error(`see: vision request threw on ${pathLabel}`, error)
    return { ok: false, status: null }
  }
}

function described(description: string) {
  return NextResponse.json({ description }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: Request) {
  const baseUrl = process.env.LLM_BASE_URL
  if (!baseUrl) return NextResponse.json({ error: 'Nadia’s snapshot service is not configured.' }, { status: 503 })

  let payload: unknown
  try { payload = await request.json() } catch { return NextResponse.json({ error: 'Please send a photo.' }, { status: 400 }) }

  const session = await auth()
  const email = session?.user?.email ?? ''
  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? ''
  if (throttled(email || `ip:${forwardedFor || 'unknown'}`)) {
    return NextResponse.json({ error: 'That’s a lot of snapshots in a minute — give me a moment before the next one.' }, { status: 429 })
  }

  const image = (payload as { image?: unknown })?.image
  if (typeof image !== 'string' || image.length > MAX_IMAGE_CHARS || !IMAGE_PATTERN.test(image)) {
    return NextResponse.json({ error: 'That photo didn’t come through as an image I can look at — please try another one.' }, { status: 400 })
  }

  // Whose key pays for the look — the chat route's resolution under
  // the same Dec 15 ruling. This route used to mirror the OLD chat
  // rule (a personal provider key ran first and NEVER fell back),
  // which is how a signed-in photo died on a retired personal model
  // while anonymous looks — served by the house key — kept working.
  // Now: the house vision path is the default for signed-in visitors
  // too; a personal key serves only when its owner opted in ("Run
  // Nadia on: My key"); and ANY failure of a personal attempt — an
  // unreadable key, an upstream error of any status, a throw, an
  // empty description — is logged (callVision logs every failure)
  // and retried ONCE on the house path while their free tier lasts.
  // At the cap the fence is the chat fence: an opted-in working
  // personal key runs; with none, the 402 below. Looks are not
  // metered, exactly as before this change.
  const houseAttempt = (): VisionAttempt | null => {
    const houseKey = process.env.LLM_API_KEY
    if (!houseKey) return null
    return { baseUrl, key: houseKey, model: 'google/gemini-2.5-flash', pathLabel: 'Otari (house key)', label: 'Otari', personal: false, temperature: 0.2, tokenLimitField: 'max_tokens' }
  }
  let attempts: VisionAttempt[] = []
  if (!email) {
    const house = houseAttempt()
    if (!house) return NextResponse.json({ error: 'Nadia’s snapshot service is not configured.' }, { status: 503 })
    attempts = [house]
  } else {
    const profile = await getPersonHome(email)
    const usage = await getPersonUsage(email)
    const tierLeft = FREE_TIER_HOUSE_REPLIES_PER_MONTH - usage.houseChatReplies
    let personal: VisionAttempt | null = null
    let unreadableKeyLabel: string | null = null
    if (profile.brainPreference === 'mine') {
      for (const provider of PERSONAL_LLM_PROVIDERS) {
        if (!(await personHasKey(email, provider.kind))) continue
        const key = await getPersonKey(email, provider.kind)
        if (!key) { unreadableKeyLabel = provider.label; break }
        personal = {
          baseUrl: provider.baseUrl,
          key,
          model: provider.model,
          pathLabel: `${provider.label} (personal key)`,
          label: provider.label,
          personal: true,
          // Vision wants a factual 0.2 — but only a provider whose
          // model accepts a temperature at all is sent one (the
          // shared table's temperature doubles as that capability
          // flag; OpenAI's reasoning family rejects the field).
          temperature: provider.temperature === undefined ? undefined : 0.2,
          tokenLimitField: provider.tokenLimitField,
          reasoningEffort: provider.reasoningEffort,
        }
        break
      }
      if (!personal && !unreadableKeyLabel && (await personHasKey(email, 'otari'))) {
        const key = await getPersonKey(email, 'otari')
        if (!key) unreadableKeyLabel = 'Otari'
        else personal = { baseUrl, key, model: 'google/gemini-2.5-flash', pathLabel: 'Otari (personal key)', label: 'Otari', personal: true, temperature: 0.2, tokenLimitField: 'max_tokens' }
      }
    }
    if (unreadableKeyLabel) {
      console.error(`see: personal ${unreadableKeyLabel} key on file could not be decrypted — the house vision path will answer instead`)
    }
    if (personal) {
      attempts = [personal]
      if (tierLeft > 0) {
        const house = houseAttempt()
        if (house) attempts.push(house)
      }
    } else if (tierLeft > 0) {
      const house = houseAttempt()
      if (!house) return NextResponse.json({ error: 'Nadia’s snapshot service is not configured.' }, { status: 503 })
      attempts = [house]
    } else if (unreadableKeyLabel) {
      return NextResponse.json(
        { error: `Your ${unreadableKeyLabel} key didn’t work — check it in Settings.`, code: 'personal_key_rejected' },
        { status: 502 },
      )
    } else {
      return NextResponse.json(
        { error: 'You’ve used this month’s free chats. Add an LLM key of your own in Settings — Otari, OpenAI, Gemini, or Anthropic — or switch “Run Nadia on” to My key, and Nadia runs on your key.', code: 'free_tier_exhausted' },
        { status: 402 },
      )
    }
  }

  for (let index = 0; index < attempts.length; index += 1) {
    const attempt = attempts[index]
    const result = await callVision(attempt, image)
    if (result.ok) return described(result.description)
    if (attempt.personal && index + 1 < attempts.length) {
      console.error(`see: personal vision failed on ${attempt.label} — falling back to the house vision path`)
      continue
    }
    if (attempt.personal && (result.status === 401 || result.status === 403)) {
      return NextResponse.json(
        { error: `Your ${attempt.label} key didn’t work — check it in Settings.`, code: 'personal_key_rejected' },
        { status: 502 },
      )
    }
    if (attempt.personal) {
      return NextResponse.json(
        { error: 'I couldn’t look at that photo just now — please try again.', code: 'personal_key_failed' },
        { status: 502 },
      )
    }
    return NextResponse.json({ error: 'I couldn’t look at that photo just now — please try again.' }, { status: 502 })
  }
  return NextResponse.json({ error: 'I couldn’t look at that photo just now — please try again.' }, { status: 502 })
}
