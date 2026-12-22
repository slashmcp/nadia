'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, Camera, Captions, Check, Copy, Mic, MicOff, Volume2, X } from 'lucide-react'
import jsQR from 'jsqr'
import { LogLevel, SimliClient } from 'simli-client'
import { signIn, signOut, useSession } from 'next-auth/react'
import { SettingsPanel } from './settings-panel'
import { NadiaChart } from './nadia-chart'
import { extractChartSpec, isChartGrounded, parseChartSpec, type ChartSpec } from '@/lib/chart'
import {
  BYOK_CHANGED_EVENT,
  clearBrowserLlmKey,
  getActiveBrowserLlmConfig,
  streamBrowserLlmChat,
  turnNeedsHouseTools,
} from '@/lib/browser-llm'
import {
  extractChoices,
  extractMemoryProposal,
  extractSettingProposal,
  type ReplyChoice,
  type SettingProposal,
} from '@/lib/reply-markers'

type Status = 'Connecting' | 'Ready' | 'Offline'
type Message = { role: 'user' | 'assistant'; content: string }
type TranscriptEntry = {
  id: string
  speaker: 'nadia' | 'you'
  text: string
  chart?: ChartSpec | null
  thumbnailUrl?: string | null
  streaming?: boolean
}
const DEFAULT_VISIBLE_CAPTION_LINES = 4
type MemoryProposalState = { text: string; state: 'pending' | 'saving' | 'saved' | 'error' }
type SettingProposalState = { setting: SettingProposal; state: 'pending' | 'saving' | 'saved' | 'error'; errorText?: string }

type Suggestion = { label: string; message: string; action?: 'mcp-proof' | 'x402-proof' }

// The greeting-state chips are the front desk's (Dec 16): book,
// ask, or leave a message. The proof actions still exist in the
// conversation (she runs proofs in chat when asked); they no longer
// own the opening row. "Get started" stays for the sign-in flow.
const baseSuggestions: Suggestion[] = [
  { label: 'Book an appointment', message: "I'd like to book an appointment with Will" },
  { label: 'What can you build for me?', message: 'What can you build for me?' },
  { label: 'Leave a message for Will', message: "I'd like to leave a message for Will" },
  { label: 'Get started', message: 'Get started' },
]

const initialGreeting = "Hi, I'm Nadia — the front desk here at Automation Alien. I can book you an appointment with Will, tell you what we build, or take a message for him. What brings you in?"

/**
 * Thrown when the browser itself — not the speech service — is what
 * stopped a sentence from playing: the shared AudioContext is still
 * suspended under the autoplay policy, or a started source never
 * finishes because the context never advances. A blocked sentence is
 * NOT a failed reply: the pump parks it and the next tap retries it,
 * without ever showing the "can't play a reply" notice.
 */
class BlockedAudioError extends Error {
  constructor() {
    super('Audio playback is blocked until the next interaction.')
    this.name = 'BlockedAudioError'
  }
}

// ---------------------------------------------------------------------------
// Conversational proofs (Dec 14): instead of a static panel covering her
// face, Nadia offers two live proofs as opening choices and runs them in
// the conversation itself. Everything shown comes from /api/proof at tap
// time — a real DeepWiki tool call, the Bazaar endpoint's live 402
// challenge, and the settled sale read from the relay ledger.
// ---------------------------------------------------------------------------
interface McpProofData {
  server?: { name?: string; url?: string }
  tool?: string
  result?: string
}

interface X402ChallengeData {
  status: number
  serviceName: string
  priceUsdc: string
  network: string
  payTo: string
  assetName: string
}

interface SaleReceiptData {
  receiptId: string
  amountUsdc: number
  txHash: string
  settledAt: string
  url: string
  basescanUrl: string
}

async function fetchProofAction<T>(action: string): Promise<T> {
  const res = await fetch('/api/proof', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  })
  const json = (await res.json().catch(() => null)) as (T & { ok?: boolean; error?: string }) | null
  if (!res.ok || !json || !json.ok) {
    throw new Error(typeof json?.error === 'string' && json.error ? json.error : 'The proof did not come back.')
  }
  return json
}

// ---------------------------------------------------------------------------
// QR / barcode decode on the visitor's own device (part of "Show
// Nadia"). The captured frame is tried locally first — BarcodeDetector
// where the browser ships it (Chrome on Android does), the bundled
// jsQR decoder everywhere else — and only a decoded payload ever
// leaves the device as text. Decoding never blocks the vision path:
// any failure, or simply no code in the frame, returns null and the
// snapshot proceeds as a plain photo.
// ---------------------------------------------------------------------------
interface DetectedBarcode { rawValue?: string; format?: string }
interface BarcodeDetectorLike { detect: (source: HTMLCanvasElement) => Promise<DetectedBarcode[]> }
interface BarcodeDetectorCtor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike
  getSupportedFormats?: () => Promise<string[]>
}

const BARCODE_FORMATS = ['qr_code', 'aztec', 'data_matrix', 'pdf417', 'code_128', 'code_39', 'code_93', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf', 'codabar']

async function decodeCodeFromCanvas(canvas: HTMLCanvasElement): Promise<{ format: string; value: string } | null> {
  try {
    const ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
    if (ctor) {
      let formats = BARCODE_FORMATS
      try {
        const supported = await ctor.getSupportedFormats?.()
        if (Array.isArray(supported) && supported.length) {
          const wanted = BARCODE_FORMATS.filter((format) => supported.includes(format))
          if (wanted.length) formats = wanted
        }
      } catch { /* keep the full wish list */ }
      const detector = new ctor({ formats })
      const codes = await detector.detect(canvas)
      const first = codes?.find((code) => typeof code.rawValue === 'string' && code.rawValue)
      if (first?.rawValue) return { format: typeof first.format === 'string' && first.format ? first.format : 'qr_code', value: first.rawValue }
    }
  } catch { /* native decode unavailable or failed — try the bundled one */ }
  try {
    const context = canvas.getContext('2d')
    if (!context) return null
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
    const code = jsQR(pixels.data, pixels.width, pixels.height)
    if (code?.data) return { format: 'qr_code', value: code.data }
  } catch { /* no readable code in the frame */ }
  return null
}

function CaptionText({ text }: { text: string }) {
  const pieces = text.split(/(\[[^\]]+\]\(https:\/\/[^\s)]+\))/g)
  return <>
    {pieces.map((piece, index) => {
      const link = piece.match(/^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/)
      return link
        ? <a key={index} href={link[2]} target="_blank" rel="noreferrer">{link[1]}</a>
        : <span key={index}>{piece}</span>
    })}
  </>
}

// Link chips derived from Nadia's latest reply itself: a site she
// mentioned becomes a button that opens it, so the row under the chat
// bar follows the conversation instead of sitting static. Commands and
// code are NOT chips — they surface in the code snippet box instead
// (see extractSnippet).
type DerivedLink = { label: string; url: string }

function deriveLinks(text: string, choiceUrls: Set<string>): DerivedLink[] {
  const links: DerivedLink[] = []
  const seenUrls = new Set<string>()
  for (const match of text.matchAll(/https:\/\/[^\s)<>\]"']+/g)) {
    const url = match[0].replace(/[.,;:]+$/, '')
    if (seenUrls.has(url) || choiceUrls.has(url)) continue
    seenUrls.add(url)
    let label = 'Open link'
    try { label = new URL(url).hostname.replace(/^www\./, '') } catch { /* keep the default label */ }
    links.push({ label, url })
    if (links.length >= 2) break
  }
  return links
}

const COMMAND_STARTERS = /^(npm|npx|pnpm|yarn|bun|curl|wget|wsl|git|cd|pip|pip3|node|deno|brew|sudo|irm|iwr|powershell|pwsh|winget|choco|scoop|docker)\b/

// The code a reply carries, for the snippet box: a fenced block wins;
// otherwise the first command-looking inline `code` span.
function extractSnippet(text: string): string | null {
  const fenced = text.match(/```[a-zA-Z0-9-]*\n([\s\S]*?)```/)
  if (fenced && fenced[1].trim()) return fenced[1].trim()
  for (const match of text.matchAll(/`([^`\n]{4,140})`/g)) {
    const span = match[1].trim()
    if (COMMAND_STARTERS.test(span)) return span
  }
  return null
}

// Her voice never spells out code or URLs — the code lives in the
// snippet box and links in the buttons below, and her sentences point
// at them ("paste the code below"). Speech gets the text with fenced
// blocks, code spans, and URLs removed.
function cleanForSpeech(text: string): string {
  return extractChartSpec(text).reply
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/`/g, '')
    .replace(/\[([^\]]+)\]\(https?:\/\/[^\s)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

// Local-only session thumbnail for "Show Nadia": rendered straight
// from the in-memory capture canvas, never uploaded or persisted.
function makeSnapshotThumbnail(captureCanvas: HTMLCanvasElement): string | null {
  try {
    const maxEdge = Math.max(captureCanvas.width, captureCanvas.height)
    if (!maxEdge) return null
    const scale = Math.min(1, 320 / maxEdge)
    const thumbCanvas = document.createElement('canvas')
    thumbCanvas.width = Math.max(1, Math.round(captureCanvas.width * scale))
    thumbCanvas.height = Math.max(1, Math.round(captureCanvas.height * scale))
    const thumbContext = thumbCanvas.getContext('2d')
    if (!thumbContext) return null
    thumbContext.drawImage(captureCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height)
    return thumbCanvas.toDataURL('image/jpeg', 0.78)
  } catch {
    return null
  }
}

function splitSentences(text: string): string[] {
  const parts = text.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) ?? []
  return parts.map((part) => part.trim()).filter(Boolean)
}

function pcmToWav(pcm: ArrayBuffer) {
  const samples = new Uint8Array(pcm)
  const header = new ArrayBuffer(44)
  const view = new DataView(header)
  const write = (offset: number, value: string) => [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)))
  write(0, 'RIFF')
  view.setUint32(4, 36 + samples.length, true)
  write(8, 'WAVE')
  write(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  write(36, 'data')
  view.setUint32(40, samples.length, true)
  return new Blob([header, samples], { type: 'audio/wav' })
}

export function NadiaStage() {
  const videoRef = useRef<HTMLVideoElement>(null)
  const simliAudioRef = useRef<HTMLAudioElement>(null)
  const simliRef = useRef<SimliClient | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const cameraVideoRef = useRef<HTMLVideoElement>(null)
  const cameraStreamRef = useRef<MediaStream | null>(null)
  const photoInputRef = useRef<HTMLInputElement>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const playingSourceRef = useRef<AudioBufferSourceNode | null>(null)
  const statusRef = useRef<Status>('Connecting')
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  const greetingSentRef = useRef(false)
  const proofRunningRef = useRef(false)
  const videoReadyRef = useRef(false)
  const tierNoticeShownRef = useRef(false)
  // Speech pump: replies stream in and are spoken sentence by sentence.
  // Every sentence carries the generation of the reply that produced
  // it; bumping the generation (new message, tool-round reset, unmount)
  // silently drops everything not yet spoken.
  const speechGenRef = useRef(0)
  const speechQueueRef = useRef<{ gen: number; text: string; audio: Promise<ArrayBuffer> }[]>([])
  const speechRunningRef = useRef(false)
  const speechClearGenRef = useRef(-1)
  // Set when the pump parked a sentence on a BlockedAudioError; the
  // next gesture's unlock restarts the pump from that sentence.
  const speechBlockedRef = useRef(false)
  // Settles the fallback player's current wait early (stopSpeech), so
  // a superseded sentence can never wedge the pump.
  const playbackSettleRef = useRef<(() => void) | null>(null)
  const unlockAudioRef = useRef<() => void>(() => undefined)
  const [status, setStatus] = useState<Status>('Connecting')
  const [faceOnline, setFaceOnline] = useState(false)
  const [bootElapsed, setBootElapsed] = useState(false)
  const [loaderMounted, setLoaderMounted] = useState(true)
  const [loaderLeaving, setLoaderLeaving] = useState(false)
  const [captionsOn, setCaptionsOn] = useState(true)
  const [captionsReady, setCaptionsReady] = useState(false)
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([])
  const [showEarlier, setShowEarlier] = useState(false)
  const captionBoxRef = useRef<HTMLDivElement | null>(null)
  const entrySeqRef = useRef(0)
  const captionsOnRef = useRef(true)
  const captionsUserToggledRef = useRef(false)
  const loadedCaptionsEmailRef = useRef<string | null>(null)
  const captionsSaveChainRef = useRef<Promise<void>>(Promise.resolve())
  const captionsPendingSaveRef = useRef<boolean | null>(null)
  const [isListening, setIsListening] = useState(false)
  const [cameraOpen, setCameraOpen] = useState(false)
  const [photoFallback, setPhotoFallback] = useState(false)
  const [seeing, setSeeing] = useState(false)
  const [isThinking, setIsThinking] = useState(false)
  const [proofRunning, setProofRunning] = useState(false)
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [bars, setBars] = useState<number[]>(Array(9).fill(0.18))
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [memoryProposal, setMemoryProposal] = useState<MemoryProposalState | null>(null)
  const chatContextRef = useRef<{ systemContent: string; groundedContextTexts: string[]; signedIn: boolean } | null>(null)
  const [settingProposal, setSettingProposal] = useState<SettingProposalState | null>(null)
  const [replyChoices, setReplyChoices] = useState<ReplyChoice[]>([])
  const [copiedAction, setCopiedAction] = useState('')
  // The MCP OAuth callback lands back here with ?settings=1 — open
  // the panel straight onto the connection the person just made.
  const [settingsOpen, setSettingsOpen] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('settings'))
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [avatarBroken, setAvatarBroken] = useState(false)
  const accountMenuRef = useRef<HTMLDivElement | null>(null)
  const { data: session, status: sessionStatus } = useSession()
  const sessionEmail = session?.user?.email ?? ''

  useEffect(() => {
    if (!accountMenuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) setAccountMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setAccountMenuOpen(false) }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [accountMenuOpen])

  // Caption toggle memory: signed-in users keep their saved preference
  // across visits, reloads, and focus returns; anonymous visitors
  // default to captions ON. Keyed on primitive sessionStatus + email
  // so NextAuth focus refreshes never overwrite an active toggle.
  useEffect(() => {
    if (sessionStatus === 'loading') return
    if (sessionStatus === 'unauthenticated' || !sessionEmail) {
      if (loadedCaptionsEmailRef.current !== null) {
        captionsOnRef.current = true
        setCaptionsOn(true)
      }
      loadedCaptionsEmailRef.current = null
      setCaptionsReady(true)
      return
    }
    if (loadedCaptionsEmailRef.current === sessionEmail) {
      setCaptionsReady(true)
      return
    }
    loadedCaptionsEmailRef.current = sessionEmail
    captionsUserToggledRef.current = false
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch('/api/profile', { cache: 'no-store' })
        if (!response.ok) return
        const data = (await response.json().catch(() => null)) as { profile?: { captionsOn?: unknown } } | null
        if (!cancelled && !captionsUserToggledRef.current && typeof data?.profile?.captionsOn === 'boolean') {
          captionsOnRef.current = data.profile.captionsOn
          setCaptionsOn(data.profile.captionsOn)
        }
      } catch {
        // Leave default ON if the profile could not be read.
      } finally {
        if (!cancelled) setCaptionsReady(true)
      }
    })()
    return () => { cancelled = true }
  }, [sessionStatus, sessionEmail])

  const persistCaptionsOn = useCallback((next: boolean) => {
    captionsPendingSaveRef.current = next
    captionsSaveChainRef.current = captionsSaveChainRef.current.then(async () => {
      while (captionsPendingSaveRef.current !== null) {
        const value = captionsPendingSaveRef.current
        captionsPendingSaveRef.current = null
        try {
          await fetch('/api/profile', {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ profile: { captionsOn: value } }),
            keepalive: true,
          })
        } catch {
          // Keep the in-session toggle intact even if the network fails.
        }
      }
    })
  }, [])

  const toggleCaptions = useCallback(() => {
    const next = !captionsOnRef.current
    captionsOnRef.current = next
    captionsUserToggledRef.current = true
    setCaptionsReady(true)
    setCaptionsOn(next)
    if (sessionEmail) persistCaptionsOn(next)
  }, [persistCaptionsOn, sessionEmail])

  const nextEntryId = useCallback(() => {
    entrySeqRef.current += 1
    return `t-${entrySeqRef.current}`
  }, [])

  const appendTranscript = useCallback((entry: Omit<TranscriptEntry, 'id'> & { id?: string }): string => {
    const id = entry.id ?? nextEntryId()
    setTranscript((current) => [...current, { ...entry, id }])
    return id
  }, [nextEntryId])

  const upsertTranscript = useCallback((id: string, entry: Omit<TranscriptEntry, 'id'>) => {
    setTranscript((current) => {
      const index = current.findIndex((item) => item.id === id)
      if (index === -1) return [...current, { ...entry, id }]
      const next = [...current]
      next[index] = { ...entry, id }
      return next
    })
  }, [])

  const removeTranscript = useCallback((id: string) => {
    setTranscript((current) => current.filter((item) => item.id !== id))
  }, [])

  const orderedSuggestions: Suggestion[] = [...baseSuggestions]
  // The chip row follows the conversation: Nadia's own choices first,
  // then link buttons derived from her latest reply, and a code snippet
  // box when her reply carries a command. The static suggestion set is
  // only the greeting state — once she has spoken, it never comes back.
  const lastAssistant = [...messages].reverse().find((message) => message.role === 'assistant')
  const derivedLinks = lastAssistant
    ? deriveLinks(lastAssistant.content, new Set(replyChoices.flatMap((choice) => (choice.url ? [choice.url] : []))))
    : []
  const snippet = lastAssistant ? extractSnippet(lastAssistant.content) : null
  const showStaticSuggestions = replyChoices.length === 0 && !lastAssistant

  const copyAction = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedAction(text)
      setTimeout(() => setCopiedAction(''), 2000)
    } catch {
      // Clipboard unavailable — the command stays readable in the caption.
    }
  }, [])
  const avatarInitials = (session?.user?.name || session?.user?.email || '?')
    .split(/\s+/)
    .map((part) => part.charAt(0))
    .slice(0, 2)
    .join('')
    .toUpperCase()

  const changeStatus = useCallback((next: Status) => {
    statusRef.current = next
    setStatus(next)
  }, [])

  const fetchChatContext = useCallback(async () => {
    try {
      const response = await fetch('/api/chat-context', { cache: 'no-store' })
      if (!response.ok) return null
      const data = (await response.json().catch(() => null)) as {
        systemContent?: unknown
        groundedContextTexts?: unknown
        signedIn?: unknown
      } | null
      if (typeof data?.systemContent !== 'string' || !data.systemContent) return null
      const grounded = Array.isArray(data.groundedContextTexts)
        ? data.groundedContextTexts.filter((item): item is string => typeof item === 'string')
        : []
      const ctx = {
        systemContent: data.systemContent,
        groundedContextTexts: grounded,
        signedIn: data.signedIn === true,
      }
      chatContextRef.current = ctx
      return ctx
    } catch {
      return null
    }
  }, [])

  // Refresh the prompt context (zero keys) whenever the user signs
  // in/out, closes Settings, or changes their browser-only BYOK state.
  useEffect(() => {
    chatContextRef.current = null
    if (getActiveBrowserLlmConfig()) {
      void fetchChatContext()
    }
  }, [fetchChatContext, sessionEmail, settingsOpen])

  useEffect(() => {
    const onByokChanged = () => {
      chatContextRef.current = null
      if (getActiveBrowserLlmConfig()) {
        void fetchChatContext()
      }
    }
    window.addEventListener(BYOK_CHANGED_EVENT, onByokChanged)
    return () => window.removeEventListener(BYOK_CHANGED_EVENT, onByokChanged)
  }, [fetchChatContext])

  useEffect(() => {
    let cancelled = false
    const isOffline = () => statusRef.current === 'Offline'
    const markOffline = () => {
      if (cancelled || statusRef.current !== 'Connecting') return
      changeStatus('Offline')
      setFaceOnline(false)
      void simliRef.current?.stop().catch(() => undefined)
      simliRef.current = null
    }
    const deadline = setTimeout(markOffline, 9500)
    const setup = async () => {
      try {
        const tokenResponse = await fetch('/api/face-session', { method: 'POST' })
        const tokenData = (await tokenResponse.json().catch(() => null)) as { session_token?: string } | null
        if (!tokenResponse.ok) {
          throw new Error('Face session unavailable')
        }
        const token = tokenData?.session_token
        if (!token || cancelled || isOffline()) return
        if (!videoRef.current || !simliAudioRef.current) throw new Error('Video output unavailable')
        const client = new SimliClient(token, videoRef.current, simliAudioRef.current, null, LogLevel.ERROR)
        simliRef.current = client
        client.on('silent', () => {
          setIsSpeaking(false)
          setBars(Array(9).fill(0.14))
        })
        client.on('error', markOffline)
        client.on('startup_error', (message) => {
          if (/failed/i.test(message)) markOffline()
        })
        await client.start()
        if (cancelled || isOffline()) {
          await client.stop().catch(() => undefined)
          return
        }
        videoReadyRef.current = true
        setFaceOnline(true)
        changeStatus('Ready')
        clearTimeout(deadline)
      } catch {
        markOffline()
      }
    }
    void setup()
    return () => {
      cancelled = true
      clearTimeout(deadline)
      speechGenRef.current += 1
      speechQueueRef.current = []
      timersRef.current.forEach(clearTimeout)
      void simliRef.current?.stop().catch(() => undefined)
      simliRef.current = null
      streamRef.current?.getTracks().forEach((track) => track.stop())
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop())
      cameraStreamRef.current = null
      playingSourceRef.current?.stop()
      void audioContextRef.current?.close()
    }
  }, [changeStatus])

  // Loading overlay: it covers the stage from the first paint and lifts
  // the moment the face session resolves — Ready or Offline. A hard cap
  // guarantees it can never trap the visitor, even if the session hangs
  // past its own deadline; chat works either way.
  useEffect(() => {
    const cap = setTimeout(() => setBootElapsed(true), 12000)
    return () => clearTimeout(cap)
  }, [])

  const booting = status === 'Connecting' && !bootElapsed

  useEffect(() => {
    if (booting || !loaderMounted) return
    setLoaderLeaving(true)
    const done = setTimeout(() => setLoaderMounted(false), 500)
    return () => clearTimeout(done)
  }, [booting, loaderMounted])

  const playPcmFallback = useCallback(async (pcm: ArrayBuffer) => {
    // An empty frame (or a lone odd byte) is not an error — there is
    // simply nothing to hear. Skipping silently beats failing the
    // whole reply's speech over a zero-length sentence; the old code
    // threw on both (Int16Array on an odd byte length, createBuffer
    // on zero frames) and the pump surfaced it as "can't play".
    if (pcm.byteLength < 2) return
    const usable = pcm.byteLength % 2 === 0 ? pcm : pcm.slice(0, pcm.byteLength - 1)
    let context = audioContextRef.current
    if (!context || context.state === 'closed') {
      context = new AudioContext({ sampleRate: 16000 })
      audioContextRef.current = context
    }
    await context.resume()
    // Autoplay policy: without a user gesture the context stays
    // suspended and nothing can render. That is a block, not a
    // failure — say so distinctly so the pump can park the sentence
    // and retry it on the next tap instead of erroring the reply.
    if (context.state !== 'running') throw new BlockedAudioError()
    const int16 = new Int16Array(usable)
    const audioBuffer = context.createBuffer(1, int16.length, 16000)
    const channel = audioBuffer.getChannelData(0)
    for (let index = 0; index < int16.length; index += 1) channel[index] = int16[index] / 32768
    const source = context.createBufferSource()
    source.buffer = audioBuffer
    source.connect(context.destination)
    playingSourceRef.current = source
    // Resolves when the sentence has actually finished playing, so the
    // speech pump can hand over to the next sentence in order. The
    // stall timer is the suspended-context guard: a source started on
    // a context that never advances never fires onended, which used
    // to wedge the pump — and every later reply's voice — for the
    // rest of the visit. Now it surfaces as a block and the sentence
    // is retried after the next tap. stopSpeech also settles the wait
    // early when a new message supersedes this sentence.
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const settle = (done: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(stallTimer)
        if (playbackSettleRef.current === settlePlayback) playbackSettleRef.current = null
        done()
      }
      const settlePlayback = () => settle(resolve)
      const stallTimer = setTimeout(() => settle(() => reject(new BlockedAudioError())), (int16.length / 16000) * 1000 + 2500)
      playbackSettleRef.current = settlePlayback
      source.onended = () => settle(resolve)
      try { source.start() } catch { settle(resolve) }
    })
  }, [])

  // Stop everything not yet heard: queued sentences drop, the
  // fallback player halts, and the face's audio buffer clears. A
  // sentence already playing on the face finishes its buffer — the
  // clear keeps it short.
  const stopSpeech = useCallback(() => {
    speechGenRef.current += 1
    speechQueueRef.current = []
    speechBlockedRef.current = false
    // Unwind a fallback playback wait immediately — stopping the
    // source alone never fires onended on a suspended context, and a
    // wedged wait would mute every later reply.
    playbackSettleRef.current?.()
    try { playingSourceRef.current?.stop() } catch { /* already stopped */ }
    if (simliRef.current && videoReadyRef.current) {
      try { simliRef.current.ClearBuffer() } catch { /* face went away */ }
    }
    setIsSpeaking(false)
    setBars(Array(9).fill(0.14))
  }, [])

  // Synthesize one sentence. Called the moment the sentence is
  // enqueued — NOT when it reaches the front of the queue — so the
  // next sentence's audio is already on its way while the current
  // one plays. That overlap is what removes the pause between
  // sentences; fetching serially inside the pump left a synthesis-
  // sized hole of dead air after every sentence.
  const fetchSpeechPcm = useCallback(async (sentence: string): Promise<ArrayBuffer> => {
    // One retry: a single dropped request on a phone network used to
    // fail the whole reply's speech and surface the "can't play"
    // notice. A second attempt a beat later costs nothing when the
    // first was a flake; a real outage still surfaces after it.
    let lastError: unknown = null
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch('/api/speak', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: sentence }),
        })
        if (!response.ok) throw new Error('Speech is unavailable right now.')
        return await response.arrayBuffer()
      } catch (error) {
        lastError = error
        if (attempt === 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 350)
            timersRef.current.push(timer)
          })
        }
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Speech is unavailable right now.')
  }, [])

  // Play one sentence's prefetched audio on the face (paced in real
  // time) or through the fallback player.
  const speakSentence = useCallback(async (gen: number, audio: Promise<ArrayBuffer>) => {
    const pcm = await audio
    if (gen !== speechGenRef.current) return
    setIsThinking(false)
    setIsSpeaking(true)
    if (statusRef.current === 'Ready' && simliRef.current && videoReadyRef.current) {
      try {
        if (speechClearGenRef.current !== gen) {
          speechClearGenRef.current = gen
          simliRef.current.ClearBuffer()
        }
        const bytes = new Uint8Array(pcm)
        const chunkSize = 6400
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          if (gen !== speechGenRef.current) return
          const chunk = bytes.slice(offset, Math.min(offset + chunkSize, bytes.length))
          simliRef.current.sendAudioData(chunk)
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, (chunk.length / 32000) * 1000)
            timersRef.current.push(timer)
          })
        }
      } catch {
        // The face's audio channel dropped mid-turn — its session can
        // end under a Ready-looking status, and the old code let the
        // throw fail the whole reply ("can't play a reply just now").
        // The sentence itself is fine: play it through the fallback
        // player instead. A BlockedAudioError from the fallback still
        // propagates, so the pump can park the sentence for the next
        // tap rather than erroring.
        if (gen !== speechGenRef.current) return
        await playPcmFallback(pcm)
      }
    } else {
      await playPcmFallback(pcm)
    }
  }, [playPcmFallback])

  // The pump drains the sentence queue in order. A failed sentence
  // ends this reply's speech (one clear error, as before) — the text
  // is already on screen in captions.
  const runSpeechPump = useCallback(async () => {
    if (speechRunningRef.current) return
    speechRunningRef.current = true
    try {
      for (;;) {
        const next = speechQueueRef.current.shift()
        if (!next) break
        if (next.gen !== speechGenRef.current) continue
        try {
          await speakSentence(next.gen, next.audio)
        } catch (reason) {
          if (reason instanceof BlockedAudioError && next.gen === speechGenRef.current) {
            // Parked, not failed: the sentence goes back to the front
            // of the queue and the next tap's audio unlock restarts
            // the pump from it. No notice — a single tap recovers it,
            // and the reply's text is already on screen in captions.
            speechQueueRef.current.unshift(next)
            speechBlockedRef.current = true
            setIsSpeaking(false)
            break
          }
          if (next.gen === speechGenRef.current) {
            speechQueueRef.current = speechQueueRef.current.filter((item) => item.gen !== next.gen)
            setIsThinking(false)
            setError('I can’t play a reply just now. You can still read it in captions.')
          }
          break
        }
      }
    } finally {
      speechRunningRef.current = false
      if (!speechQueueRef.current.length) {
        setIsSpeaking(false)
        setBars(Array(9).fill(0.14))
      }
    }
  }, [speakSentence])

  const enqueueSentence = useCallback((gen: number, sentence: string) => {
    const clean = sentence.trim()
    if (!clean) return
    // Start synthesis NOW, in parallel with whatever is playing.
    // The no-op catch keeps an early rejection from surfacing as an
    // unhandled rejection before the pump awaits the promise; the
    // pump's own await still sees the failure.
    const audio = fetchSpeechPcm(clean)
    audio.catch(() => undefined)
    speechQueueRef.current.push({ gen, text: clean, audio })
    void runSpeechPump()
  }, [fetchSpeechPcm, runSpeechPump])

  // Audio unlock: browsers refuse audible playback until the visitor
  // has interacted, and mobile browsers re-suspend the context when
  // the tab hides. Every pointer/key gesture re-runs this: resume the
  // shared context, nudge the face's audio element (WebRTC audio is
  // autoplay-gated the same way — the greeting can stream to a muted
  // element on a cold load), and if the pump parked a sentence on a
  // block, restart it — the blocked reply is heard a beat after the
  // tap instead of dying with the "can't play" notice.
  const unlockAudio = useCallback(() => {
    const context = audioContextRef.current ?? new AudioContext()
    audioContextRef.current = context
    void context.resume().catch(() => undefined)
    const faceAudio = simliAudioRef.current
    if (faceAudio && faceAudio.paused) void faceAudio.play().catch(() => undefined)
    if (speechBlockedRef.current) {
      speechBlockedRef.current = false
      void runSpeechPump()
    }
  }, [runSpeechPump])

  useEffect(() => { unlockAudioRef.current = unlockAudio }, [unlockAudio])

  useEffect(() => {
    const onGesture = () => unlockAudioRef.current()
    window.addEventListener('pointerdown', onGesture)
    window.addEventListener('keydown', onGesture)
    return () => {
      window.removeEventListener('pointerdown', onGesture)
      window.removeEventListener('keydown', onGesture)
    }
  }, [])

  // Speak a complete text (the greeting): queue its sentences through
  // the same pump the streamed replies use. Transcript entries are
  // managed explicitly by callers so speakers and attachments stay accurate.
  const speakText = useCallback((text: string) => {
    const gen = speechGenRef.current
    const sentences = splitSentences(cleanForSpeech(text))
    if (!sentences.length) {
      if (text.trim()) enqueueSentence(gen, 'Here you go — it is in the box below.')
      return
    }
    for (const sentence of sentences) enqueueSentence(gen, sentence)
  }, [enqueueSentence])


  // Run one of the two opening proofs in the conversation. The tap lands
  // as the visitor's message, Nadia answers with a natural pending line,
  // and the live result replaces it as her reply — followed by the next
  // step as choices: the other proof, or getting started.
  const runProof = useCallback(async (kind: 'mcp' | 'x402') => {
    if (proofRunningRef.current) return
    proofRunningRef.current = true
    setProofRunning(true)
    stopSpeech()
    setError('')
    setMemoryProposal(null)
    setSettingProposal(null)
    setReplyChoices([])
    const label = kind === 'mcp' ? 'Run a live MCP tool call' : 'Inspect the paid API (x402)'
    const pending = kind === 'mcp'
      ? 'One moment — I’m calling DeepWiki now, a public MCP server I don’t run.'
      : 'One moment — I’m asking my Bazaar endpoint for its live payment terms.'
    setMessages((current) => [...current, { role: 'user', content: label }])
    appendTranscript({ speaker: 'you', text: label })
    const proofReplyId = appendTranscript({ speaker: 'nadia', text: pending, streaming: true })
    setIsThinking(true)
    speakText(pending)
    const otherChoice: ReplyChoice = kind === 'mcp'
      ? { label: 'Inspect the paid API (x402)', action: 'x402-proof' }
      : { label: 'Run a live MCP tool call', action: 'mcp-proof' }
    try {
      let final = ''
      if (kind === 'mcp') {
        const data = await fetchProofAction<McpProofData & { result?: string }>('mcp')
        const result = typeof data.result === 'string' ? data.result.trim() : ''
        if (!result) throw new Error('The tool call did not come back.')
        final = `Done — DeepWiki answered live: ${result} That is a real tool call on a public MCP server I don’t run, made just now at your tap.`
      } else {
        const [challengeData, receiptData] = await Promise.all([
          fetchProofAction<{ challenge?: X402ChallengeData }>('challenge'),
          fetchProofAction<{ receipt?: SaleReceiptData }>('receipt'),
        ])
        const challenge = challengeData.challenge
        const receipt = receiptData.receipt
        if (!challenge || !receipt) throw new Error('The inspection did not come back.')
        final = `Here is the live answer: my Bazaar endpoint replied HTTP ${challenge.status} Payment Required — ${challenge.priceUsdc} ${challenge.assetName} on Base (${challenge.network}), payable to ${challenge.payTo}. One real sale has already settled under receipt ${receipt.receiptId}: [verify the settlement on BaseScan](${receipt.basescanUrl}). That proves the terms are real and the settlement is machine-to-machine, in USDC on Base.`
      }
      setMessages((current) => [...current, { role: 'assistant', content: final }])
      upsertTranscript(proofReplyId, { speaker: 'nadia', text: final, streaming: false })
      setReplyChoices([otherChoice, { label: 'Get started', message: 'Get started' }])
      stopSpeech()
      if (kind === 'mcp') {
        speakText(final)
      } else {
        // Her voice points at the screen instead of spelling out the
        // address, the receipt id, or the link — the caption carries them.
        enqueueSentence(speechGenRef.current, 'Here is the live answer — the payment terms and the settled receipt link are on screen.')
      }
    } catch {
      const failure = kind === 'mcp'
        ? 'That live tool call didn’t come back just now. We can try the other proof, or get started.'
        : 'I couldn’t fetch the live payment terms just now. We can try the other proof, or get started.'
      setMessages((current) => [...current, { role: 'assistant', content: failure }])
      upsertTranscript(proofReplyId, { speaker: 'nadia', text: failure, streaming: false })
      setReplyChoices([otherChoice, { label: 'Get started', message: 'Get started' }])
      stopSpeech()
      speakText(failure)
    } finally {
      proofRunningRef.current = false
      setProofRunning(false)
      setIsThinking(false)
    }
  }, [appendTranscript, enqueueSentence, speakText, stopSpeech, upsertTranscript])

  const sendMessage = useCallback(async (text: string, options?: { skipTranscriptUserAppend?: boolean }) => {
    const trimmed = text.trim().slice(0, 2000)
    if (!trimmed || isThinking || proofRunningRef.current) return
    // A new message silences whatever the last reply still had queued.
    stopSpeech()
    const gen = speechGenRef.current
    setError('')
    setMemoryProposal(null)
    setSettingProposal(null)
    setReplyChoices([])
    const nextMessages: Message[] = [...messages, { role: 'user', content: trimmed }]
    setMessages(nextMessages)
    if (!options?.skipTranscriptUserAppend) {
      appendTranscript({ speaker: 'you', text: trimmed })
    }
    const assistantEntryId = nextEntryId()
    let sawDone = false
    setIsThinking(true)

    const parseChoices = (raw: unknown): ReplyChoice[] => {
      if (!Array.isArray(raw)) return []
      const parsed: ReplyChoice[] = []
      for (const candidate of raw) {
        if (!candidate || typeof candidate !== 'object') continue
        const item = candidate as Record<string, unknown>
        if (typeof item.label !== 'string' || !item.label) continue
        if (item.action === 'signin') parsed.push({ label: item.label, action: 'signin' })
        else if (typeof item.url === 'string' && item.url.startsWith('https://')) parsed.push({ label: item.label, url: item.url })
        else parsed.push({ label: item.label, message: typeof item.message === 'string' && item.message ? item.message : item.label })
        if (parsed.length >= 4) break
      }
      return parsed
    }
    const applyTier = (tier: unknown) => {
      const houseLeft = (tier as { houseRepliesLeft?: unknown } | undefined)?.houseRepliesLeft
      if (typeof houseLeft === 'number' && houseLeft <= 20 && !tierNoticeShownRef.current) {
        tierNoticeShownRef.current = true
        setNotice('Your free chats are nearly used up — add an LLM key of your own in Settings. It stays in your browser and goes straight to the provider.')
      }
    }
    const applyDone = (data: { reply: string; chart?: unknown; memoryProposal?: unknown; settingProposal?: unknown; choices?: unknown; tier?: unknown }) => {
      const chart = parseChartSpec(data.chart)
      setMessages((current) => [...current, { role: 'assistant', content: data.reply }])
      upsertTranscript(assistantEntryId, { speaker: 'nadia', text: data.reply, chart, streaming: false })
      if (typeof data.memoryProposal === 'string' && data.memoryProposal) {
        setMemoryProposal({ text: data.memoryProposal, state: 'pending' })
      }
      const setting = data.settingProposal as SettingProposal | undefined
      if (setting && typeof setting === 'object' && typeof setting.kind === 'string' && typeof setting.label === 'string') {
        setSettingProposal({ setting, state: 'pending' })
      }
      setReplyChoices(parseChoices(data.choices))
      applyTier(data.tier)
    }

    // Sentence drainer for the speech pump: complete sentences are cut
    // from the streamed text as they arrive (fenced code is swallowed
    // whole, never spoken) and queued in order.
    let speechBuffer = ''
    let fenceOpen = false
    let spokeAny = false
    const drainSpeech = (flush: boolean) => {
      for (;;) {
        if (fenceOpen) {
          const close = speechBuffer.indexOf('```')
          if (close === -1) { if (flush) speechBuffer = ''; break }
          speechBuffer = speechBuffer.slice(close + 3)
          fenceOpen = false
          continue
        }
        if (speechBuffer.startsWith('```')) { fenceOpen = true; speechBuffer = speechBuffer.slice(3); continue }
        const fenceAt = speechBuffer.indexOf('```')
        const head = fenceAt === -1 ? speechBuffer : speechBuffer.slice(0, fenceAt)
        const sentence = head.match(/^[\s\S]*?[.!?…]+["')\]]*(?=\s)/)
        if (sentence && sentence[0].trim()) {
          const cleaned = cleanForSpeech(sentence[0])
          if (cleaned) { spokeAny = true; enqueueSentence(gen, cleaned) }
          speechBuffer = speechBuffer.slice(sentence[0].length).replace(/^\s+/, '')
          continue
        }
        if (fenceAt > 0) {
          const cleaned = cleanForSpeech(head)
          if (cleaned) { spokeAny = true; enqueueSentence(gen, cleaned) }
          speechBuffer = speechBuffer.slice(fenceAt)
          continue
        }
        break
      }
      if (flush) {
        if (!fenceOpen && speechBuffer.trim()) {
          const cleaned = cleanForSpeech(speechBuffer)
          if (cleaned) { spokeAny = true; enqueueSentence(gen, cleaned) }
        }
        speechBuffer = ''
      }
    }

    const resetPartialTurn = () => {
      removeTranscript(assistantEntryId)
      speechBuffer = ''
      fenceOpen = false
      spokeAny = false
      speechQueueRef.current = speechQueueRef.current.filter((item) => item.gen !== gen)
    }

    const runHouseChatTurn = async (options?: { afterBrowserKeyFailure?: boolean }): Promise<void> => {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: nextMessages.slice(-24) }),
      })
      const contentType = response.headers.get('content-type') ?? ''
      if (!response.ok || !response.body || !contentType.includes('application/x-ndjson')) {
        const data = (await response.json().catch(() => null)) as {
          reply?: unknown; chart?: unknown; error?: unknown; code?: unknown; memoryProposal?: unknown; settingProposal?: unknown; choices?: unknown; tier?: unknown
        } | null
        if (!response.ok || !data || typeof data.reply !== 'string') {
          if (data?.code === 'free_tier_exhausted' && typeof data.error === 'string') {
            if (options?.afterBrowserKeyFailure) {
              throw new Error('Your personal key didn’t work — check it in Settings.')
            }
            setIsThinking(false)
            setNotice(data.error)
            return
          }
          throw new Error(typeof data?.error === 'string' && data.error ? data.error : 'Nadia is unavailable right now.')
        }
        sawDone = true
        applyDone({ reply: data.reply, chart: data.chart, memoryProposal: data.memoryProposal, settingProposal: data.settingProposal, choices: data.choices, tier: data.tier })
        speakText(data.reply)
        setIsThinking(false)
        return
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let ndBuffer = ''
      let streamed = ''
      let streamError: string | null = null
      const handleEvent = (event: Record<string, unknown>) => {
        if (event.type === 'delta' && typeof event.text === 'string') {
          streamed += event.text
          upsertTranscript(assistantEntryId, { speaker: 'nadia', text: streamed, streaming: true })
          speechBuffer += event.text
          drainSpeech(false)
        } else if (event.type === 'reset') {
          streamed = ''
          resetPartialTurn()
        } else if (event.type === 'error') {
          streamError = typeof event.error === 'string' && event.error ? event.error : 'Nadia is unavailable right now.'
        } else if (event.type === 'done' && typeof event.reply === 'string') {
          sawDone = true
          applyDone({ reply: event.reply, chart: event.chart, memoryProposal: event.memoryProposal, settingProposal: event.settingProposal, choices: event.choices, tier: event.tier })
          drainSpeech(true)
          if (!spokeAny) enqueueSentence(gen, 'Here you go — it is in the box below.')
          setIsThinking(false)
        }
      }
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        ndBuffer += decoder.decode(value, { stream: true })
        let newline = -1
        while ((newline = ndBuffer.indexOf('\n')) >= 0) {
          const line = ndBuffer.slice(0, newline).trim()
          ndBuffer = ndBuffer.slice(newline + 1)
          if (!line) continue
          try { handleEvent(JSON.parse(line) as Record<string, unknown>) } catch { /* a torn line is skipped */ }
        }
      }
      if (streamError) throw new Error(streamError)
      if (!sawDone) throw new Error('Nadia is unavailable right now.')
    }

    try {
      const browserLlm = getActiveBrowserLlmConfig()
      if (browserLlm && !turnNeedsHouseTools(trimmed)) {
        const context = chatContextRef.current ?? (await fetchChatContext())
        if (!context) {
          await runHouseChatTurn()
          return
        }
        let streamed = ''
        try {
          const result = await streamBrowserLlmChat({
            config: browserLlm,
            systemContent: context.systemContent,
            messages: nextMessages.slice(-24),
            onDelta: (chunk) => {
              streamed += chunk
              upsertTranscript(assistantEntryId, { speaker: 'nadia', text: streamed, streaming: true })
              speechBuffer += chunk
              drainSpeech(false)
            },
          })
          if (result.requestedHouseTools) {
            resetPartialTurn()
            await runHouseChatTurn()
            return
          }
          const finalText = result.text.trim()
          const withChart = extractChartSpec(finalText)
          let chart: ChartSpec | null = withChart.chart
          if (chart) {
            const grounded = isChartGrounded(chart, {
              contextTexts: [
                ...context.groundedContextTexts,
                ...nextMessages.slice(-24).map((m) => m.content),
              ],
              toolTexts: [],
            })
            if (!grounded) {
              console.warn(`[chat] dropped ungrounded browser-direct chart "${chart.title}"`)
              chart = null
            }
          }
          const withChoices = extractChoices(withChart.reply)
          const afterSetting = context.signedIn ? extractSettingProposal(withChoices.reply) : { reply: withChoices.reply, setting: null }
          const extracted = context.signedIn ? extractMemoryProposal(afterSetting.reply) : { reply: afterSetting.reply, proposal: null }
          let reply = extracted.reply
          if (!reply && chart) reply = 'Here is the chart.'
          const leadingTrim = result.text.length - result.text.trimStart().length
          const remaining = reply.slice(Math.max(0, result.emitted - leadingTrim))
          if (remaining) {
            speechBuffer += remaining
          }
          sawDone = true
          applyDone({
            reply,
            ...(chart ? { chart } : {}),
            ...(extracted.proposal ? { memoryProposal: extracted.proposal } : {}),
            ...(afterSetting.setting ? { settingProposal: afterSetting.setting } : {}),
            ...(withChoices.choices.length ? { choices: withChoices.choices } : {}),
          })
          drainSpeech(true)
          if (!spokeAny) enqueueSentence(gen, 'Here you go — it is in the box below.')
          setIsThinking(false)
          return
        } catch (browserErr) {
          console.warn(
            '[chat] browser-direct LLM failed — retrying once on house service:',
            browserErr instanceof Error ? browserErr.message : 'unknown error',
          )
          resetPartialTurn()
          await runHouseChatTurn({ afterBrowserKeyFailure: true })
          return
        }
      }
      await runHouseChatTurn()
    } catch (reason) {
      if (!sawDone) removeTranscript(assistantEntryId)
      setIsThinking(false)
      setError(reason instanceof Error ? reason.message : 'I couldn’t send that just now.')
    }
  }, [appendTranscript, enqueueSentence, fetchChatContext, isThinking, messages, nextEntryId, removeTranscript, speakText, stopSpeech, upsertTranscript])

  const handleTypedSubmit = useCallback((event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const text = draft.trim()
    if (!text || isThinking || proofRunningRef.current) return
    setDraft('')
    void sendMessage(text)
  }, [draft, isThinking, sendMessage])

  // Memory writes only on the person's approval (charter). A decline
  // simply dismisses the proposal — nothing is written, no receipt.
  const decideMemory = useCallback(async (approved: boolean) => {
    if (!memoryProposal || memoryProposal.state === 'saving' || memoryProposal.state === 'saved') return
    if (!approved) {
      setMemoryProposal(null)
      return
    }
    const text = memoryProposal.text
    setMemoryProposal({ text, state: 'saving' })
    try {
      const response = await fetch('/api/memory', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      })
      if (!response.ok) throw new Error('Memory save failed')
      setMemoryProposal({ text, state: 'saved' })
      const timer = setTimeout(() => setMemoryProposal(null), 3200)
      timersRef.current.push(timer)
    } catch {
      setMemoryProposal({ text, state: 'error' })
    }
  }, [memoryProposal])

  // Setting proposals (the onboarding interview) apply through the same
  // profile API the Settings form uses — one tap, validated server-side.
  // A 'key' proposal never carries a key: it just opens Settings, where
  // keys are typed into their proper fields.
  const decideSetting = useCallback(async (approved: boolean) => {
    if (!settingProposal || settingProposal.state === 'saving' || settingProposal.state === 'saved') return
    const setting = settingProposal.setting
    if (!approved) {
      setSettingProposal(null)
      return
    }
    if (setting.kind === 'key') {
      setSettingProposal(null)
      setSettingsOpen(true)
      return
    }
    setSettingProposal({ setting, state: 'saving' })
    try {
      let patch: Record<string, unknown> | null = null
      if (setting.kind === 'voice' && setting.voiceId) patch = { voiceId: setting.voiceId }
      else if (setting.kind === 'face' && setting.faceId) patch = { faceId: setting.faceId }
      else if (setting.kind === 'charter' && setting.text) patch = { charterAdditions: setting.text }
      else if (setting.kind === 'goals' && setting.text) patch = { goals: setting.text }
      else if (setting.kind === 'mcpServer' && setting.name && setting.url) {
        const current = await fetch('/api/profile')
        if (!current.ok) throw new Error('Profile load failed')
        const data = (await current.json()) as { profile?: { mcpServers?: { name: string; url: string; addedAt: string }[] } }
        const existing = data.profile?.mcpServers ?? []
        if (!existing.some((server) => server.url === setting.url)) {
          patch = { mcpServers: [...existing, { name: setting.name, url: setting.url, addedAt: new Date().toISOString() }] }
        }
      }
      if (patch) {
        const response = await fetch('/api/profile', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ profile: patch }),
        })
        if (!response.ok) {
          const data = (await response.json().catch(() => null)) as { error?: unknown } | null
          throw new Error(typeof data?.error === 'string' && data.error ? data.error : 'Setting save failed')
        }
      }
      setSettingProposal({ setting, state: 'saved' })
      const timer = setTimeout(() => setSettingProposal(null), 3200)
      timersRef.current.push(timer)
    } catch (reason) {
      setSettingProposal({ setting, state: 'error', errorText: reason instanceof Error ? reason.message : undefined })
    }
  }, [settingProposal])

  useEffect(() => {
    if ((status === 'Ready' || status === 'Offline') && !greetingSentRef.current) {
      greetingSentRef.current = true
      appendTranscript({ speaker: 'nadia', text: initialGreeting })
      speakText(initialGreeting)
    }
  }, [appendTranscript, status, speakText])

  const startRecording = useCallback(async () => {
    if (isListening || isThinking) return
    setError('')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const context = audioContextRef.current ?? new AudioContext()
      audioContextRef.current = context
      await context.resume()
      const source = context.createMediaStreamSource(stream)
      const analyser = context.createAnalyser()
      analyser.fftSize = 256
      source.connect(analyser)
      const levels = new Uint8Array(analyser.frequencyBinCount)
      let frame = 0
      const measure = () => {
        analyser.getByteFrequencyData(levels)
        const average = levels.reduce((sum, value) => sum + value, 0) / levels.length / 255
        setBars(Array.from({ length: 9 }, (_, index) => {
          const bucket = Math.floor(index * levels.length / 9)
          return Math.max(0.12, Math.min(1, levels[bucket] / 140 + average * 0.45))
        }))
        if (mediaRecorderRef.current?.state === 'recording') frame = requestAnimationFrame(measure)
      }
      const recorder = new MediaRecorder(stream)
      chunksRef.current = []
      recorder.ondataavailable = (event) => { if (event.data.size) chunksRef.current.push(event.data) }
      recorder.onstop = async () => {
        cancelAnimationFrame(frame)
        stream.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        setIsListening(false)
        setBars(Array(9).fill(0.14))
        if (!chunksRef.current.length) return
        setIsThinking(true)
        try {
          const form = new FormData()
          form.append('audio', new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' }), 'voice.webm')
          const result = await fetch('/api/transcribe', { method: 'POST', body: form })
          const data = await result.json()
          if (!result.ok || !data.text) throw new Error(data.error || 'I couldn’t hear that clearly.')
          setIsThinking(false)
          await sendMessage(data.text)
        } catch (reason) {
          setIsThinking(false)
          setError(reason instanceof Error ? reason.message : 'Voice input is unavailable right now.')
        }
      }
      recorder.start(250)
      mediaRecorderRef.current = recorder
      setIsListening(true)
      frame = requestAnimationFrame(measure)
    } catch {
      setError('Allow microphone access to talk with Nadia.')
      setIsListening(false)
    }
  }, [isListening, isThinking, sendMessage])

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop()
  }, [])

  // ------------------------------------------------------------------
  // "Show Nadia": one deliberate snapshot. The camera opens only on
  // the visitor's tap; the viewfinder is local and transient (nothing
  // is captured, sent, or stored while aiming); the shutter takes
  // exactly one frame, then every camera track stops. The frame is
  // tried for a QR/barcode decode on this device, sent to /api/see
  // for a text description, and the description — plus any decoded
  // payload, verbatim — becomes the chat turn. The photo itself never
  // leaves this flow and is stored nowhere. If the camera cannot
  // open at all (permission denied for good, or no camera), the
  // system photo picker feeds the same pipeline instead — one
  // deliberate pick, and no camera permission is needed for it.
  // ------------------------------------------------------------------
  const stopCamera = useCallback(() => {
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop())
    cameraStreamRef.current = null
    if (cameraVideoRef.current) cameraVideoRef.current.srcObject = null
    setCameraOpen(false)
  }, [])

  // When the camera cannot open, the conversation must not dead-end:
  // she says one plain sentence in her voice — with the exact
  // recovery when permission is the blocker — and the stage offers
  // the file fallback ("Take or pick a photo"), which needs no
  // camera permission at all. No error codes, no dead button.
  const offerPhotoFallback = useCallback((sentence: string) => {
    setMessages((current) => [...current, { role: 'assistant', content: sentence }])
    appendTranscript({ speaker: 'nadia', text: sentence })
    speakText(sentence)
    setPhotoFallback(true)
  }, [appendTranscript, speakText])

  const openCamera = useCallback(async () => {
    if (cameraOpen || isThinking || proofRunningRef.current) return
    setError('')
    // A camera already sitting in the browser's "denied" state never
    // shows a permission popup again — getUserMedia would reject
    // instantly and the button would look dead. Where the
    // Permissions API exists, check first and go straight to the
    // recovery sentence + fallback. 'prompt' and 'granted' proceed
    // to getUserMedia normally (the browser shows its popup).
    let permissionState: PermissionState | null = null
    try {
      const permissionStatus = await navigator.permissions?.query({ name: 'camera' as PermissionName })
      permissionState = permissionStatus?.state ?? null
    } catch { permissionState = null }
    if (permissionState === 'denied') {
      offerPhotoFallback('I can’t open your camera — your browser has it blocked for this site. To allow it: tap the icon at the left of the address bar, then Permissions, then Camera, then Allow, and tap the camera button again — or use “Take or pick a photo” below, which needs no camera permission.')
      return
    }
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('Camera unavailable', 'NotFoundError')
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      cameraStreamRef.current = stream
      setPhotoFallback(false)
      setCameraOpen(true)
    } catch (reason) {
      const errorName = (reason as { name?: string } | null)?.name
      if (errorName === 'NotAllowedError' || errorName === 'SecurityError') {
        // Denied at the prompt (or pre-denied in a browser without
        // the Permissions API): same recovery, same fallback.
        offerPhotoFallback('I can’t open your camera — your browser has it blocked for this site. To allow it: tap the icon at the left of the address bar, then Permissions, then Camera, then Allow, and tap the camera button again — or use “Take or pick a photo” below, which needs no camera permission.')
      } else {
        // NotFoundError / OverconstrainedError / unavailable: no
        // camera this browser can offer — the fallback is the whole
        // answer, not an apology trail.
        offerPhotoFallback('I can’t find a camera to open on this device — but take or pick a photo with the button below and I’ll look at it just the same.')
      }
    }
  }, [cameraOpen, isThinking, offerPhotoFallback])

  // Attach the stream once the viewfinder is mounted; Escape closes
  // it without a capture.
  useEffect(() => {
    if (!cameraOpen) return
    const video = cameraVideoRef.current
    if (video && cameraStreamRef.current) {
      video.srcObject = cameraStreamRef.current
      void video.play().catch(() => undefined)
    }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') stopCamera() }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [cameraOpen, stopCamera])

  // The one snapshot pipeline, shared by the live camera frame and
  // the file fallback: try the frame for a local QR/barcode decode,
  // downscale it for the trip to /api/see, and compose the chat turn
  // from the returned description (plus any decoded payload,
  // verbatim). The image itself is never stored — only that text
  // rides into the conversation.
  const processSnapshotCanvas = useCallback(async (captureCanvas: HTMLCanvasElement) => {
    const thumbnailUrl = makeSnapshotThumbnail(captureCanvas)
    appendTranscript({ speaker: 'you', text: 'Showed a photo', thumbnailUrl })
    setSeeing(true)
    setError('')
    try {
      const qr = await decodeCodeFromCanvas(captureCanvas)
      const sendCanvas = document.createElement('canvas')
      const sendScale = Math.min(1, 1280 / Math.max(captureCanvas.width, captureCanvas.height))
      sendCanvas.width = Math.round(captureCanvas.width * sendScale)
      sendCanvas.height = Math.round(captureCanvas.height * sendScale)
      const sendContext = sendCanvas.getContext('2d')
      if (!sendContext) throw new Error('Snapshot unavailable')
      sendContext.drawImage(captureCanvas, 0, 0, sendCanvas.width, sendCanvas.height)
      const image = sendCanvas.toDataURL('image/jpeg', 0.85)
      const response = await fetch('/api/see', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ image }),
      })
      const data = (await response.json().catch(() => null)) as { description?: unknown; error?: unknown } | null
      if (!response.ok || !data || typeof data.description !== 'string' || !data.description.trim()) {
        throw new Error(typeof data?.error === 'string' && data.error ? data.error : 'I couldn’t look at that photo just now — please try again.')
      }
      const description = data.description.trim()
      let composed = `[Snapshot] I just showed you a photo of mine. A vision model described it for you: “${description}”`
      if (qr) {
        const value = qr.value.trim()
        const shown = value.length > 900 ? `${value.slice(0, 900)}… (the code holds ${value.length} characters in all)` : value
        composed += `\nThe photo also held a code my browser decoded on my phone. Its exact contents: ${shown}`
        composed += /^https?:\/\/\S+$/i.test(value)
          ? '\nPlease open that link with your browser and tell me what it actually leads to. Start your reply by quoting the link exactly as I gave it.'
          : '\nPlease read those contents back to me exactly, word for word, and tell me what kind of code it is.'
      }
      await sendMessage(composed.slice(0, 2000), { skipTranscriptUserAppend: true })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'I couldn’t look at that photo just now — please try again.')
    } finally {
      setSeeing(false)
    }
  }, [appendTranscript, sendMessage])

  const captureSnapshot = useCallback(async () => {
    const video = cameraVideoRef.current
    if (!video || !video.videoWidth || !video.videoHeight || seeing) return
    // Capture near viewfinder size (capped) — big enough for the
    // local decoder — then downscale again for the trip to /api/see.
    const captureCanvas = document.createElement('canvas')
    const captureScale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight))
    captureCanvas.width = Math.round(video.videoWidth * captureScale)
    captureCanvas.height = Math.round(video.videoHeight * captureScale)
    const captureContext = captureCanvas.getContext('2d')
    if (!captureContext) { stopCamera(); return }
    captureContext.drawImage(video, 0, 0, captureCanvas.width, captureCanvas.height)
    stopCamera()
    await processSnapshotCanvas(captureCanvas)
  }, [seeing, stopCamera, processSnapshotCanvas])

  // File fallback: when the camera cannot open (permission denied
  // for good, or no camera at all), the visitor takes or picks a
  // photo through the system picker — on Android that opens the
  // native camera with NO web camera permission involved. The
  // chosen file becomes a canvas and enters the exact pipeline the
  // live frame uses; one deliberate pick, same privacy shape.
  const onPhotoFilePicked = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || seeing || isThinking) return
    setPhotoFallback(false)
    if (!file.type.startsWith('image/')) {
      setError('That photo didn’t come through as an image I can look at — please try another one.')
      return
    }
    try {
      const bitmap = await createImageBitmap(file)
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(bitmap.width * scale)
      canvas.height = Math.round(bitmap.height * scale)
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Snapshot unavailable')
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      bitmap.close()
      await processSnapshotCanvas(canvas)
    } catch {
      setError('That photo didn’t come through as an image I can look at — please try another one.')
    }
  }, [seeing, isThinking, processSnapshotCanvas])

  const visibleTranscript = transcript.filter(
    (entry) => entry.text.trim().length > 0 || Boolean(entry.chart) || Boolean(entry.thumbnailUrl),
  )
  const hiddenCaptionCount = Math.max(0, visibleTranscript.length - DEFAULT_VISIBLE_CAPTION_LINES)
  const displayedTranscript = showEarlier
    ? visibleTranscript
    : visibleTranscript.slice(-DEFAULT_VISIBLE_CAPTION_LINES)
  const hasDisplayedChart = displayedTranscript.some((entry) => Boolean(entry.chart))
  const lastTranscriptEntry = visibleTranscript.at(-1)
  const standaloneVisual = !captionsOn
    ? [...visibleTranscript.slice(-2)].reverse().find((entry) => Boolean(entry.chart) || Boolean(entry.thumbnailUrl)) ?? null
    : null
  const hasSuggestions = replyChoices.length > 0 || derivedLinks.length > 0 || showStaticSuggestions
  const hasDockExtras =
    status === 'Offline' ||
    Boolean(notice) ||
    Boolean(error) ||
    Boolean(memoryProposal) ||
    Boolean(settingProposal) ||
    Boolean(snippet) ||
    photoFallback ||
    hasSuggestions

  useEffect(() => {
    if (showEarlier || !captionsOn || !captionsReady) return
    const box = captionBoxRef.current
    if (box) box.scrollTop = box.scrollHeight
  }, [captionsOn, captionsReady, lastTranscriptEntry?.chart, lastTranscriptEntry?.id, lastTranscriptEntry?.text, lastTranscriptEntry?.thumbnailUrl, showEarlier, visibleTranscript.length])

  return (
    <main className="nadia-stage">
      <audio ref={simliAudioRef} autoPlay playsInline className="sr-only" />
      <header className="stage-header">
        <div className="identity-pill">
          <span className="brand-mark" aria-hidden="true">Л</span>
          <span className="identity-name">Nadia</span>
          <span className={`status-dot status-${status.toLowerCase()}`} />
          <span className="status-label">{status}</span>
        </div>
        <div className="header-actions">
          {session?.user ? (
            <div className="account-menu-wrap" ref={accountMenuRef}>
              <button className="account-avatar-button" type="button" onClick={() => setAccountMenuOpen((value) => !value)} aria-haspopup="menu" aria-expanded={accountMenuOpen} aria-label="Your account">
                {session.user.image && !avatarBroken ? (
                  <img className="account-avatar" src={session.user.image} alt="" referrerPolicy="no-referrer" onError={() => setAvatarBroken(true)} />
                ) : (
                  <span className="account-avatar-fallback" aria-hidden="true">{avatarInitials}</span>
                )}
              </button>
              {accountMenuOpen && (
                <div className="account-menu" role="menu">
                  <button className="account-menu-item" type="button" role="menuitem" onClick={() => { setAccountMenuOpen(false); setSettingsOpen(true) }}>Settings</button>
                  <button className="account-menu-item" type="button" role="menuitem" onClick={() => { setAccountMenuOpen(false); clearBrowserLlmKey(); void signOut() }}>Sign out</button>
                </div>
              )}
            </div>
          ) : (
            <>
              <button className="account-button" type="button" onClick={() => setSettingsOpen(true)}>Settings</button>
              <button className="account-button" type="button" onClick={() => void signIn('google')}>Sign in</button>
            </>
          )}
        </div>
      </header>

      <div className="stage-viewport">
        <div className="stage-photo" aria-hidden="true" />
        <video ref={videoRef} className={`stage-video ${faceOnline ? 'is-visible' : ''}`} autoPlay playsInline muted aria-hidden="true" tabIndex={-1} />
        {loaderMounted && (
          <div className={`stage-loader ${loaderLeaving ? 'is-leaving' : ''}`} role="status" aria-label="Nadia is connecting">
            <div className="loader-identity">
              <span className="brand-mark loader-mark" aria-hidden="true">Л</span>
              <span className="loader-name">Nadia</span>
            </div>
            <div className="loader-status" aria-hidden="true">
              <span className="loader-dot" />
              <span>Connecting</span>
            </div>
          </div>
        )}
      </div>

      <section className="stage-dock" aria-label="Conversation with Nadia">
        {hasDockExtras && (
          <div className="dock-extras">
            {status === 'Offline' && <div className="offline-notice" role="status">Face unavailable — chat and voice are ready.</div>}
            {notice && <div className="error-note" role="status">{notice}</div>}
            {error && <div className="error-note" role="status">{error}</div>}
            {memoryProposal && (
              <div className="memory-proposal" role="group" aria-label="Something Nadia would like to remember">
                {memoryProposal.state === 'saved' ? (
                  <p className="memory-proposal-text">Remembered.</p>
                ) : (
                  <>
                    <p className="memory-proposal-text">Nadia would like to remember: <span>&ldquo;{memoryProposal.text}&rdquo;</span></p>
                    {memoryProposal.state === 'error' && <p className="memory-proposal-error">That didn&rsquo;t save — try again.</p>}
                    <div className="memory-proposal-actions">
                      <button type="button" onClick={() => void decideMemory(true)} disabled={memoryProposal.state === 'saving'}>
                        {memoryProposal.state === 'saving' ? 'Saving…' : 'Remember it'}
                      </button>
                      <button type="button" onClick={() => void decideMemory(false)} disabled={memoryProposal.state === 'saving'}>Not now</button>
                    </div>
                  </>
                )}
              </div>
            )}
            {settingProposal && (
              <div className="memory-proposal" role="group" aria-label="A setting Nadia suggests">
                {settingProposal.state === 'saved' ? (
                  <p className="memory-proposal-text">Saved.</p>
                ) : settingProposal.setting.kind === 'key' ? (
                  <>
                    <p className="memory-proposal-text">{settingProposal.setting.label} goes in Settings — keys never travel through chat.</p>
                    <div className="memory-proposal-actions">
                      <button type="button" onClick={() => void decideSetting(true)}>Open Settings</button>
                      <button type="button" onClick={() => void decideSetting(false)}>Later</button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="memory-proposal-text">
                      Apply this setting? <span>{settingProposal.setting.label}</span>
                      {(settingProposal.setting.kind === 'charter' || settingProposal.setting.kind === 'goals') && settingProposal.setting.text ? <>: <span>&ldquo;{settingProposal.setting.text}&rdquo;</span></> : null}
                      {settingProposal.setting.kind === 'mcpServer' && settingProposal.setting.url ? <> — <span>{settingProposal.setting.url}</span></> : null}
                    </p>
                    {settingProposal.state === 'error' && <p className="memory-proposal-error">{settingProposal.errorText ?? 'That didn’t save — try again.'}</p>}
                    <div className="memory-proposal-actions">
                      <button type="button" onClick={() => void decideSetting(true)} disabled={settingProposal.state === 'saving'}>
                        {settingProposal.state === 'saving' ? 'Saving…' : 'Apply'}
                      </button>
                      <button type="button" onClick={() => void decideSetting(false)} disabled={settingProposal.state === 'saving'}>Skip</button>
                    </div>
                  </>
                )}
              </div>
            )}
            {snippet && (
              <div className="code-snippet" role="group" aria-label="Code from Nadia">
                <pre className="code-snippet-body"><code>{snippet}</code></pre>
                <button type="button" className="code-snippet-copy" onClick={() => void copyAction(snippet)}>
                  {copiedAction === snippet ? <><Check aria-hidden="true" /> Copied</> : <><Copy aria-hidden="true" /> Copy</>}
                </button>
              </div>
            )}
            {photoFallback && (
              <div className="photo-fallback" role="group" aria-label="Show Nadia a photo without opening the camera">
                <button type="button" className="photo-fallback-button" disabled={isThinking || seeing} onClick={() => photoInputRef.current?.click()}>
                  <Camera aria-hidden="true" /> Take or pick a photo
                </button>
                <button type="button" className="photo-fallback-dismiss" onClick={() => setPhotoFallback(false)}>Not now</button>
              </div>
            )}
            {hasSuggestions && (
              <div className="suggestions" aria-label="Suggested questions">
                {replyChoices.map((choice) => choice.action === 'signin'
                  ? <button key={choice.label} type="button" className="suggestion-chip" onClick={() => void signIn('google')}>{choice.label}</button>
                  : choice.action === 'mcp-proof' || choice.action === 'x402-proof'
                    ? <button key={choice.label} type="button" className="suggestion-chip" disabled={isThinking || proofRunning} onClick={() => void runProof(choice.action === 'mcp-proof' ? 'mcp' : 'x402')}>{choice.label}</button>
                    : choice.url
                      ? <a key={choice.label} className="suggestion-chip suggestion-chip-link" href={choice.url} target="_blank" rel="noreferrer">{choice.label}</a>
                      : <button key={choice.label} type="button" className="suggestion-chip" disabled={isThinking || proofRunning} onClick={() => void sendMessage(choice.message ?? choice.label)}>{choice.label}</button>)}
                {derivedLinks.map((link) => <a key={link.url} className="suggestion-chip suggestion-chip-link" href={link.url} target="_blank" rel="noreferrer">{link.label}</a>)}
                {showStaticSuggestions && orderedSuggestions.map((suggestion) => <button key={suggestion.label} type="button" className="suggestion-chip" disabled={isThinking || proofRunning} onClick={() => suggestion.action ? void runProof(suggestion.action === 'mcp-proof' ? 'mcp' : 'x402') : void sendMessage(suggestion.message)}>{suggestion.label}</button>)}
              </div>
            )}
          </div>
        )}
        <input ref={photoInputRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(event) => void onPhotoFilePicked(event)} />
        <div className={`stage-bottom-bar${showEarlier ? ' stage-bottom-bar-expanded' : ''}${hasDisplayedChart ? ' stage-bottom-bar-has-chart' : ''}`}>
          {captionsReady && captionsOn && visibleTranscript.length > 0 && (
            <div
              ref={captionBoxRef}
              className={`caption-box${showEarlier ? ' caption-box-expanded' : ''}${hasDisplayedChart ? ' caption-box-has-chart' : ''}`}
              aria-live="polite"
              aria-relevant="additions text"
            >
              {hiddenCaptionCount > 0 && (
                <button
                  type="button"
                  className="caption-earlier-toggle"
                  aria-expanded={showEarlier}
                  onClick={() => setShowEarlier((value) => !value)}
                >
                  {showEarlier ? 'Hide earlier' : `Show earlier (${hiddenCaptionCount})`}
                </button>
              )}
              <div className="caption-lines">
                {displayedTranscript.map((entry) => (
                  <div key={entry.id} className={`caption-line caption-line-${entry.speaker}`} data-speaker={entry.speaker}>
                    <span className="caption-speaker">{entry.speaker === 'nadia' ? 'Nadia' : 'You'}</span>
                    <div className="caption-line-body">
                      {entry.text && (
                        <span className="caption-line-text"><CaptionText text={entry.text} /></span>
                      )}
                      {entry.thumbnailUrl && (
                        <div className="caption-thumb-wrap">
                          <img className="caption-thumb" src={entry.thumbnailUrl} alt="Photo shown to Nadia" />
                        </div>
                      )}
                      {entry.chart && <NadiaChart spec={entry.chart} />}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {captionsReady && !captionsOn && standaloneVisual && (
            <div className="stage-visual-card" role="region" aria-label={standaloneVisual.chart ? standaloneVisual.chart.title : 'Photo shown to Nadia'}>
              {standaloneVisual.thumbnailUrl && (
                <div className="caption-thumb-wrap">
                  <img className="caption-thumb" src={standaloneVisual.thumbnailUrl} alt="Photo shown to Nadia" />
                </div>
              )}
              {standaloneVisual.chart && <NadiaChart spec={standaloneVisual.chart} />}
            </div>
          )}
          <form className="chat-input-row" onSubmit={handleTypedSubmit}>
            <input
              type="text"
              className="chat-input"
              data-agent-check="input"
              aria-label="Message Nadia"
              placeholder="Type a message…"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              disabled={isThinking || proofRunning}
              maxLength={2000}
            />
            <button
              type="submit"
              className="chat-send-button"
              data-agent-check="send"
              aria-label="Send message"
              disabled={!draft.trim() || isThinking || proofRunning}
            >
              <ArrowUp aria-hidden="true" />
            </button>
          </form>
          <div className="bottom-controls-row">
            <div className="bottom-controls-left">
              <div className="voice-bars" role="img" aria-label="Microphone level — lights up only while your microphone hears you">
                {bars.map((level, index) => <span key={index} style={{ '--bar-level': level, '--bar-index': index } as React.CSSProperties} />)}
              </div>
              <span className="voice-hint" aria-live="polite">{seeing ? 'Looking…' : isListening ? 'Listening' : isThinking ? 'Thinking' : isSpeaking ? 'Speaking' : 'Hold to talk'}</span>
            </div>
            <div className="bottom-controls-primary">
              <button
                type="button"
                className={`mic-button ${isListening ? 'mic-listening' : ''}`}
                aria-label={isListening ? 'Release to send your voice message' : 'Press and hold to talk'}
                aria-pressed={isListening}
                disabled={isThinking}
                onPointerDown={(event) => {
                  event.preventDefault()
                  if (event.button === 0) void startRecording()
                }}
                onPointerUp={stopRecording}
                onPointerLeave={stopRecording}
                onPointerCancel={stopRecording}
                onKeyDown={(event) => { if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) { event.preventDefault(); void startRecording() } }}
                onKeyUp={(event) => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); stopRecording() } }}
              >
                {isListening ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
              </button>
              <button
                type="button"
                className="camera-button"
                aria-label="Show Nadia a photo"
                title="Show Nadia"
                disabled={isThinking || seeing || cameraOpen}
                onClick={() => void openCamera()}
              >
                <Camera aria-hidden="true" />
              </button>
            </div>
            <div className="bottom-controls-right">
              <span className="speaking-slot" aria-hidden="true">{isSpeaking && <Volume2 className="speaking-icon" />}</span>
              <button className={`cc-button ${captionsOn ? 'cc-active' : ''}`} type="button" onClick={toggleCaptions} aria-pressed={captionsOn} aria-label={captionsOn ? 'Turn captions off' : 'Turn captions on'}>
                <Captions aria-hidden="true" />
                <span>CC</span>
              </button>
            </div>
          </div>
        </div>
      </section>
      {cameraOpen && (
        <div className="camera-overlay" role="dialog" aria-modal="true" aria-label="Show Nadia a photo">
          <video ref={cameraVideoRef} className="camera-video" autoPlay playsInline muted aria-hidden="true" />
          <p className="camera-note">One photo, only when you tap. Nothing is recorded or stored.</p>
          <div className="camera-actions">
            <button type="button" className="camera-cancel" onClick={stopCamera}>
              <X aria-hidden="true" /> Cancel
            </button>
            <button type="button" className="camera-shutter" onClick={() => void captureSnapshot()} aria-label="Take the photo and show Nadia">
              <span className="camera-shutter-ring" aria-hidden="true" />
              Show Nadia
            </button>
          </div>
        </div>
      )}
      <SettingsPanel
        open={settingsOpen}
        signedIn={Boolean(session?.user)}
        onSignIn={() => void signIn('google')}
        onClose={() => setSettingsOpen(false)}
      />
    </main>
  )
}
