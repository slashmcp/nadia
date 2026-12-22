'use client'

import { safeEmitLength } from '@/lib/chart'
import {
  getLlmPreset,
  resolveBrowserLlmTarget,
  type BrowserLlmProviderId,
} from '@/lib/llm-providers'

export const BYOK_CHANGED_EVENT = 'nadia:byok-changed'
const SESSION_STORAGE_KEY = 'nadia.browser.llm.v1'

export interface BrowserLlmState {
  mode: 'house' | 'mine'
  provider: BrowserLlmProviderId
  apiKey: string
  customBaseUrl: string
  customModel: string
}

const DEFAULT_STATE: BrowserLlmState = {
  mode: 'house',
  provider: 'otari',
  apiKey: '',
  customBaseUrl: '',
  customModel: '',
}

let memoryState: BrowserLlmState = { ...DEFAULT_STATE }
let hydrated = false

function isBrowser(): boolean {
  return typeof window !== 'undefined'
}

function normalizeProvider(value: unknown): BrowserLlmProviderId {
  if (
    value === 'otari' ||
    value === 'openai' ||
    value === 'anthropic' ||
    value === 'gemini' ||
    value === 'custom'
  ) {
    return value
  }
  return 'otari'
}

function emitChanged(): void {
  if (!isBrowser()) return
  window.dispatchEvent(new Event(BYOK_CHANGED_EVENT))
}

function persistSession(state: BrowserLlmState): void {
  if (!isBrowser()) return
  try {
    if (!state.apiKey.trim()) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY)
      return
    }
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // sessionStorage may be blocked in strict privacy contexts — keep in-memory copy only.
  }
}

function ensureHydrated(): void {
  if (hydrated || !isBrowser()) return
  hydrated = true
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Partial<BrowserLlmState>
    if (!parsed || typeof parsed !== 'object') return
    const apiKey = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : ''
    memoryState = {
      mode: parsed.mode === 'mine' && apiKey ? 'mine' : 'house',
      provider: normalizeProvider(parsed.provider),
      apiKey,
      customBaseUrl: typeof parsed.customBaseUrl === 'string' ? parsed.customBaseUrl.trim() : '',
      customModel: typeof parsed.customModel === 'string' ? parsed.customModel.trim() : '',
    }
  } catch {
    memoryState = { ...DEFAULT_STATE }
  }
}

export function getBrowserLlmState(): BrowserLlmState {
  ensureHydrated()
  return { ...memoryState }
}

export function getActiveBrowserLlmConfig(): BrowserLlmState | null {
  const state = getBrowserLlmState()
  if (state.mode !== 'mine' || !state.apiKey.trim()) return null
  if (state.provider === 'custom' && (!state.customBaseUrl.trim() || !state.customModel.trim())) {
    return null
  }
  return state
}

export function setBrowserLlmMode(mode: 'house' | 'mine'): void {
  ensureHydrated()
  memoryState = {
    ...memoryState,
    mode: mode === 'mine' ? 'mine' : 'house',
  }
  persistSession(memoryState)
  emitChanged()
}

export function saveBrowserLlmKey(next: {
  provider: BrowserLlmProviderId
  apiKey: string
  customBaseUrl?: string
  customModel?: string
  mode?: 'house' | 'mine'
}): BrowserLlmState {
  ensureHydrated()
  const apiKey = next.apiKey.trim()
  memoryState = {
    mode: next.mode ?? (apiKey ? 'mine' : 'house'),
    provider: normalizeProvider(next.provider),
    apiKey,
    customBaseUrl: (next.customBaseUrl ?? memoryState.customBaseUrl).trim(),
    customModel: (next.customModel ?? memoryState.customModel).trim(),
  }
  persistSession(memoryState)
  emitChanged()
  return { ...memoryState }
}

export function clearBrowserLlmKey(): void {
  hydrated = true
  memoryState = { ...DEFAULT_STATE }
  if (isBrowser()) {
    try {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY)
    } catch {
      // ignore
    }
  }
  emitChanged()
}

/**
 * Hard guard ensuring a visitor key can NEVER be sent to Nadia's own
 * domains or core.seller.glazyr.com. Returns the normalized base URL
 * or throws an Error with a user-facing message.
 */
export function assertSafeByokBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) throw new Error('Enter a base URL for your custom router.')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('That base URL is not valid.')
  }
  const host = parsed.hostname.toLowerCase()
  const isLocal = host === 'localhost' || host === '127.0.0.1'
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('Router base URLs must use https (http is allowed only for localhost).')
  }
  const currentHost = isBrowser() ? window.location.hostname.toLowerCase() : ''
  const forbidden =
    host === 'nadia-psi.vercel.app' ||
    host === 'core.seller.glazyr.com' ||
    host === 'glazyr.com' ||
    host.endsWith('.glazyr.com') ||
    (Boolean(currentHost) && !isLocal && host === currentHost)
  if (forbidden) {
    throw new Error('Your personal key can only go directly to an external provider — never to Nadia.')
  }
  const cleaned = parsed.toString().replace(/\/+$/, '')
  return cleaned.endsWith('/chat/completions')
    ? cleaned.slice(0, -'/chat/completions'.length)
    : cleaned
}

export async function validateBrowserLlmKey(candidate: {
  provider: BrowserLlmProviderId
  apiKey: string
  customBaseUrl?: string
  customModel?: string
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const apiKey = candidate.apiKey.trim()
  if (!apiKey) return { ok: false, error: 'Paste your API key first.' }
  if (apiKey.length > 512) return { ok: false, error: 'That key is too long.' }

  let baseUrl: string
  try {
    const rawBase =
      candidate.provider === 'custom'
        ? candidate.customBaseUrl ?? ''
        : getLlmPreset(candidate.provider).baseUrl
    baseUrl = assertSafeByokBaseUrl(rawBase)
  } catch (reason) {
    return { ok: false, error: reason instanceof Error ? reason.message : 'That base URL is not valid.' }
  }

  if (candidate.provider === 'custom' && !(candidate.customModel ?? '').trim()) {
    return { ok: false, error: 'Enter the model name for your custom router.' }
  }

  const target = resolveBrowserLlmTarget({
    provider: candidate.provider,
    apiKey,
    customBaseUrl: baseUrl,
    customModel: candidate.customModel,
  })

  if (candidate.provider !== 'custom' && candidate.provider !== 'otari') {
    const preset = getLlmPreset(candidate.provider)
    if (preset.modelsUrl && preset.modelsHeaders) {
      try {
        const modelsResponse = await fetch(preset.modelsUrl, {
          headers: preset.modelsHeaders(apiKey),
          signal: AbortSignal.timeout(10000),
          cache: 'no-store',
        })
        if (!modelsResponse.ok) {
          if (modelsResponse.status === 400 || modelsResponse.status === 401 || modelsResponse.status === 403) {
            return { ok: false, error: `Your ${target.label} key was not accepted — check it and try again.` }
          }
          return { ok: false, error: `Couldn’t reach ${target.label} to check that key — try again.` }
        }
      } catch {
        return { ok: false, error: `Couldn’t reach ${target.label} directly from your browser — check CORS or your connection.` }
      }
    }
  }

  try {
    const response = await fetch(target.endpoint, {
      method: 'POST',
      headers: target.headers,
      body: JSON.stringify({
        model: target.model,
        messages: [{ role: 'user', content: 'Say ok.' }],
        ...(target.temperature !== undefined ? { temperature: target.temperature } : {}),
        ...(target.reasoningEffort ? { reasoning_effort: target.reasoningEffort } : {}),
        [target.tokenLimitField]: 16,
      }),
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
    })
    if (response.ok) return { ok: true }
    if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404) {
      return { ok: false, error: `Your ${target.label} key or model was not accepted — check it and try again.` }
    }
    return { ok: false, error: `Couldn’t check that key with ${target.label} — try again.` }
  } catch {
    return { ok: false, error: `Couldn’t reach ${target.label} directly from your browser — check the URL, CORS, or your connection.` }
  }
}

const HOUSE_TOOLS_PATTERNS: RegExp[] = [
  /^\[Snapshot\]/i,
  /\b(book|schedule|reschedule|appointment|availability|available slot|open slot|calendar|meet with will|time with will|call with will)\b/i,
  /\b(leave (him |will |a )?message|take a message|pass along a message|send (will|him) a message|reach will)\b/i,
  /\b(weather|forecast|temperature|directions|route to|near me|google maps|restaurant|coffee shop|address of)\b/i,
  /https?:\/\/\S+/i,
  /\b(browse|open (the |this |that )?(site|page|link|url)|read (the |this |that )?(site|page|link|url)|check (the |this |that )?(site|page|link|url)|live web|glazyr)\b/i,
  /\b(github|repo|repository|pull request|commit|issue|deepwiki|mcp|notion|linear|sentry|figma|context7|atlassian|stripe|supabase|neon|cloudflare)\b/i,
]

export function turnNeedsHouseTools(userText: string): boolean {
  const text = userText.trim()
  if (!text) return false
  return HOUSE_TOOLS_PATTERNS.some((pattern) => pattern.test(text))
}

export class BrowserLlmError extends Error {
  status: number | null
  constructor(message: string, status: number | null = null) {
    super(message)
    this.name = 'BrowserLlmError'
    this.status = status
  }
}

export async function streamBrowserLlmChat(args: {
  config: BrowserLlmState
  systemContent: string
  messages: { role: 'user' | 'assistant'; content: string }[]
  signal?: AbortSignal
  onDelta: (chunk: string) => void
}): Promise<{ text: string; emitted: number; requestedHouseTools: boolean }> {
  const { config, systemContent, messages, signal, onDelta } = args
  const rawBase =
    config.provider === 'custom'
      ? config.customBaseUrl
      : getLlmPreset(config.provider).baseUrl
  const safeBase = assertSafeByokBaseUrl(rawBase)
  const target = resolveBrowserLlmTarget({
    provider: config.provider,
    apiKey: config.apiKey,
    customBaseUrl: safeBase,
    customModel: config.customModel,
  })
  if (!target.model) throw new BrowserLlmError('No model configured for your browser key.')

  const timeoutSignal = AbortSignal.timeout(45000)
  const combinedSignal =
    signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, timeoutSignal])
      : signal ?? timeoutSignal

  const response = await fetch(target.endpoint, {
    method: 'POST',
    headers: target.headers,
    body: JSON.stringify({
      model: target.model,
      messages: [{ role: 'system', content: systemContent }, ...messages],
      ...(target.temperature !== undefined ? { temperature: target.temperature } : {}),
      ...(target.reasoningEffort ? { reasoning_effort: target.reasoningEffort } : {}),
      [target.tokenLimitField]: 480,
      stream: true,
    }),
    signal: combinedSignal,
    cache: 'no-store',
  })

  if (!response.ok) {
    throw new BrowserLlmError(`Provider answered ${response.status}.`, response.status)
  }

  const contentType = response.headers.get('content-type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    const data = (await response.json().catch(() => null)) as {
      choices?: { message?: { content?: unknown } }[]
    } | null
    const rawContent = data?.choices?.[0]?.message?.content
    const text = typeof rawContent === 'string'
      ? rawContent
      : Array.isArray(rawContent)
        ? rawContent.map((part) => {
            const item = part as { type?: unknown; text?: unknown }
            return item?.type === 'text' && typeof item.text === 'string' ? item.text : ''
          }).join('')
        : ''
    if (!text.trim()) throw new BrowserLlmError('Empty reply from provider.')
    if (text.trim() === '[HOUSE_TOOLS]') {
      return { text: '', emitted: 0, requestedHouseTools: true }
    }
    const safe = safeEmitLength(text)
    if (safe > 0) onDelta(text.slice(0, safe))
    return { text, emitted: safe, requestedHouseTools: false }
  }

  let roundText = ''
  let emitted = 0
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let sseBuffer = ''
  let streamDone = false

  while (!streamDone) {
    const { done, value } = await reader.read()
    if (done) break
    sseBuffer += decoder.decode(value, { stream: true })
    let newline = -1
    while ((newline = sseBuffer.indexOf('\n')) >= 0) {
      const line = sseBuffer.slice(0, newline).trim()
      sseBuffer = sseBuffer.slice(newline + 1)
      if (!line.startsWith('data:')) continue
      const dataText = line.slice(5).trim()
      if (dataText === '[DONE]') {
        streamDone = true
        break
      }
      let chunk: { choices?: { delta?: { content?: unknown } }[] }
      try {
        chunk = JSON.parse(dataText) as typeof chunk
      } catch {
        continue
      }
      const deltaContent = chunk?.choices?.[0]?.delta?.content
      if (typeof deltaContent === 'string' && deltaContent) {
        roundText += deltaContent
        const safe = safeEmitLength(roundText)
        if (safe > emitted) {
          onDelta(roundText.slice(emitted, safe))
          emitted = safe
        }
      }
    }
  }

  if (!roundText.trim()) throw new BrowserLlmError('Empty reply from provider.')
  if (roundText.trim() === '[HOUSE_TOOLS]') {
    return { text: '', emitted, requestedHouseTools: true }
  }
  return { text: roundText, emitted, requestedHouseTools: false }
}
