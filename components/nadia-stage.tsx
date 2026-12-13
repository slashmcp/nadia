'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, Captions, Check, Copy, Mic, MicOff, Volume2 } from 'lucide-react'
import { LogLevel, SimliClient } from 'simli-client'
import { signIn, signOut, useSession } from 'next-auth/react'
import { SettingsPanel } from './settings-panel'

type Status = 'Connecting' | 'Ready' | 'Offline'
type Message = { role: 'user' | 'assistant'; content: string }
type ReplyChoice = { label: string; message?: string; url?: string }
type MemoryProposalState = { text: string; state: 'pending' | 'saving' | 'saved' | 'error' }

type Suggestion = { label: string; message: string; os?: 'windows' | 'linux' | 'ios' }

const baseSuggestions: Suggestion[] = [
  { label: 'What is Glazyr', message: 'What is Glazyr?' },
]

// One tap and Nadia walks the visitor through installing Glazyr on
// THEIR system — the front door's whole job, as a button.
const osSuggestions: Suggestion[] = [
  { label: 'Windows', message: "I'm on Windows — walk me through installing Glazyr, step by step.", os: 'windows' },
  { label: 'Linux', message: "I'm on Linux — walk me through installing Glazyr, step by step.", os: 'linux' },
  { label: 'iOS', message: "I'm on iOS — how does Glazyr work for me?", os: 'ios' },
]

function detectVisitorOs(): 'windows' | 'linux' | 'ios' | null {
  if (typeof navigator === 'undefined') return null
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  if (/Android/i.test(ua)) return null
  if (/Windows/i.test(ua)) return 'windows'
  if (/Linux/i.test(ua)) return 'linux'
  return null
}

const initialGreeting = "Hi, I'm Nadia. Ask me anything — or tap a choice below."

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

// Action chips derived from Nadia's latest reply itself: a link she
// mentioned becomes a button that opens it, and a command she gave in
// backticks becomes a copy button — so the row under the chat bar follows
// the conversation instead of sitting static.
type DerivedAction =
  | { kind: 'link'; label: string; url: string }
  | { kind: 'copy'; label: string; text: string }

const COMMAND_STARTERS = /^(npm|npx|pnpm|yarn|bun|curl|wget|wsl|git|cd|pip|pip3|node|deno|brew|sudo|irm|iwr|powershell|pwsh|winget|choco|scoop|docker)\b/

function deriveActions(text: string, choiceUrls: Set<string>): DerivedAction[] {
  const actions: DerivedAction[] = []
  const seenUrls = new Set<string>()
  let linkCount = 0
  for (const match of text.matchAll(/https:\/\/[^\s)<>\]"']+/g)) {
    const url = match[0].replace(/[.,;:]+$/, '')
    if (seenUrls.has(url) || choiceUrls.has(url)) continue
    seenUrls.add(url)
    let label = 'Open link'
    try { label = new URL(url).hostname.replace(/^www\./, '') } catch { /* keep the default label */ }
    actions.push({ kind: 'link', label, url })
    linkCount += 1
    if (linkCount >= 2) break
  }
  for (const match of text.matchAll(/`([^`\n]{4,140})`/g)) {
    const span = match[1].trim()
    if (COMMAND_STARTERS.test(span)) {
      actions.push({ kind: 'copy', label: 'Copy command', text: span })
      break
    }
  }
  return actions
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

function meterValues(buffer: ArrayBuffer) {
  const samples = new Int16Array(buffer)
  const count = 9
  const stride = Math.max(1, Math.floor(samples.length / count))
  return Array.from({ length: count }, (_, index) => {
    let energy = 0
    const end = Math.min(samples.length, (index + 1) * stride)
    for (let sample = index * stride; sample < end; sample += 1) energy += (samples[sample] / 32768) ** 2
    return Math.max(0.12, Math.min(1, Math.sqrt(energy / Math.max(1, end - index * stride)) * 3.5))
  })
}

export function NadiaStage() {
  const videoRef = useRef<HTMLVideoElement>(null)
  const simliAudioRef = useRef<HTMLAudioElement>(null)
  const simliRef = useRef<SimliClient | null>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const playingSourceRef = useRef<AudioBufferSourceNode | null>(null)
  const statusRef = useRef<Status>('Connecting')
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  const greetingSentRef = useRef(false)
  const videoReadyRef = useRef(false)
  const tierNoticeShownRef = useRef(false)
  const [status, setStatus] = useState<Status>('Connecting')
  const [faceOnline, setFaceOnline] = useState(false)
  const [captionsOn, setCaptionsOn] = useState(true)
  const [caption, setCaption] = useState('')
  const [isListening, setIsListening] = useState(false)
  const [isThinking, setIsThinking] = useState(false)
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [bars, setBars] = useState<number[]>(Array(9).fill(0.18))
  const [input, setInput] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [faceNotice, setFaceNotice] = useState('')
  const [memoryProposal, setMemoryProposal] = useState<MemoryProposalState | null>(null)
  const [replyChoices, setReplyChoices] = useState<ReplyChoice[]>([])
  const [copiedAction, setCopiedAction] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [avatarBroken, setAvatarBroken] = useState(false)
  const [visitorOs, setVisitorOs] = useState<'windows' | 'linux' | 'ios' | null>(null)
  const accountMenuRef = useRef<HTMLDivElement | null>(null)
  const { data: session } = useSession()

  useEffect(() => { setVisitorOs(detectVisitorOs()) }, [])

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

  const orderedSuggestions: Suggestion[] = [
    ...baseSuggestions,
    ...(visitorOs
      ? [...osSuggestions.filter((suggestion) => suggestion.os === visitorOs), ...osSuggestions.filter((suggestion) => suggestion.os !== visitorOs)]
      : osSuggestions),
  ]
  // The chip row follows the conversation: Nadia's own choices first,
  // then actions derived from her latest reply (links, commands). The
  // static suggestion set is only the greeting state — once she has
  // spoken, it never comes back.
  const lastAssistant = [...messages].reverse().find((message) => message.role === 'assistant')
  const derivedActions = lastAssistant
    ? deriveActions(lastAssistant.content, new Set(replyChoices.flatMap((choice) => (choice.url ? [choice.url] : []))))
    : []
  const showStaticSuggestions = replyChoices.length === 0 && derivedActions.length === 0 && !lastAssistant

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
        const tokenData = (await tokenResponse.json().catch(() => null)) as { session_token?: string; code?: string } | null
        if (!tokenResponse.ok) {
          // A personal Simli key failure gets its own notice — it is the
          // visitor's key, not a busy house face, and the copy says so.
          if (tokenData?.code === 'personal_key_rejected') setFaceNotice('Your Simli key didn’t work — check it in Settings. Chat and voice are still ready.')
          else if (tokenData?.code === 'personal_key_unreachable') setFaceNotice('Simli couldn’t be reached on your key — try again in a moment.')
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
      timersRef.current.forEach(clearTimeout)
      void simliRef.current?.stop().catch(() => undefined)
      simliRef.current = null
      streamRef.current?.getTracks().forEach((track) => track.stop())
      playingSourceRef.current?.stop()
      void audioContextRef.current?.close()
    }
  }, [changeStatus])

  const playPcmFallback = useCallback(async (pcm: ArrayBuffer) => {
    const context = audioContextRef.current ?? new AudioContext({ sampleRate: 16000 })
    audioContextRef.current = context
    await context.resume()
    const int16 = new Int16Array(pcm)
    const audioBuffer = context.createBuffer(1, int16.length, 16000)
    const channel = audioBuffer.getChannelData(0)
    for (let index = 0; index < int16.length; index += 1) channel[index] = int16[index] / 32768
    const source = context.createBufferSource()
    source.buffer = audioBuffer
    source.connect(context.destination)
    playingSourceRef.current = source
    source.start()
    source.onended = () => {
      setIsSpeaking(false)
      setBars(Array(9).fill(0.14))
    }
    const samples = new Int16Array(pcm)
    const step = Math.max(1, Math.floor(samples.length / 9))
    setBars(Array.from({ length: 9 }, (_, index) => {
      const start = index * step
      const stop = Math.min(samples.length, start + step)
      let energy = 0
      for (let sample = start; sample < stop; sample += 1) energy += (samples[sample] / 32768) ** 2
      return Math.min(1, Math.max(0.18, Math.sqrt(energy / Math.max(1, stop - start)) * 3.5))
    }))
  }, [])

  const speak = useCallback(async (text: string) => {
    setCaption(text)
    setIsThinking(true)
    try {
      const response = await fetch('/api/speak', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      })
      if (!response.ok) throw new Error('Speech is unavailable right now.')
      const pcm = await response.arrayBuffer()
      setIsThinking(false)
      setIsSpeaking(true)
      if (statusRef.current === 'Ready' && simliRef.current && videoReadyRef.current) {
        simliRef.current.ClearBuffer()
        const bytes = new Uint8Array(pcm)
        const chunkSize = 6400
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          const chunk = bytes.slice(offset, Math.min(offset + chunkSize, bytes.length))
          simliRef.current.sendAudioData(chunk)
          setBars(meterValues(chunk.buffer))
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, (chunk.length / 32000) * 1000)
            timersRef.current.push(timer)
          })
        }
        const timer = setTimeout(() => {
          setIsSpeaking(false)
          setBars(Array(9).fill(0.14))
        }, 600)
        timersRef.current.push(timer)
      } else {
        await playPcmFallback(pcm)
      }
    } catch {
      setIsThinking(false)
      setIsSpeaking(false)
      setBars(Array(9).fill(0.14))
      setError('I can’t play a reply just now. You can still read it in captions.')
    }
  }, [playPcmFallback])

  const sendMessage = useCallback(async (text: string) => {
    const trimmed = text.trim().slice(0, 2000)
    if (!trimmed || isThinking) return
    setError('')
    setInput('')
    setMemoryProposal(null)
    setReplyChoices([])
    const nextMessages: Message[] = [...messages, { role: 'user', content: trimmed }]
    setMessages(nextMessages)
    setCaption('')
    setIsThinking(true)
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: nextMessages.slice(-8) }),
      })
      const data = await response.json()
      if (!response.ok || typeof data.reply !== 'string') {
        // The free-tier pause is a system notice, not a reply from Nadia
        // and not an error — she never said it.
        if (data?.code === 'free_tier_exhausted' && typeof data.error === 'string') {
          setIsThinking(false)
          setNotice(data.error)
          return
        }
        throw new Error(data.error || 'Nadia is unavailable right now.')
      }
      setMessages((current) => [...current, { role: 'assistant', content: data.reply }])
      if (typeof data.memoryProposal === 'string' && data.memoryProposal) {
        setMemoryProposal({ text: data.memoryProposal, state: 'pending' })
      }
      if (Array.isArray(data.choices)) {
        const parsed: ReplyChoice[] = []
        for (const candidate of data.choices as unknown[]) {
          if (!candidate || typeof candidate !== 'object') continue
          const item = candidate as Record<string, unknown>
          if (typeof item.label !== 'string' || !item.label) continue
          if (typeof item.url === 'string' && item.url.startsWith('https://')) parsed.push({ label: item.label, url: item.url })
          else parsed.push({ label: item.label, message: typeof item.message === 'string' && item.message ? item.message : item.label })
          if (parsed.length >= 4) break
        }
        setReplyChoices(parsed)
      }
      const houseLeft = (data.tier as { houseRepliesLeft?: unknown } | undefined)?.houseRepliesLeft
      if (typeof houseLeft === 'number' && houseLeft <= 20 && !tierNoticeShownRef.current) {
        tierNoticeShownRef.current = true
        setNotice('Your free chats are nearly used up — add your Otari key in Settings and Nadia keeps running on your key.')
      }
      await speak(data.reply)
    } catch (reason) {
      setIsThinking(false)
      setError(reason instanceof Error ? reason.message : 'I couldn’t send that just now.')
    }
  }, [isThinking, messages, speak])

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

  useEffect(() => {
    if ((status === 'Ready' || status === 'Offline') && !greetingSentRef.current) {
      greetingSentRef.current = true
      void speak(initialGreeting)
    }
  }, [status, speak])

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

  const submitText = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void sendMessage(input)
  }

  const visibleCaption = caption || (messages.at(-1)?.role === 'assistant' ? messages.at(-1)?.content || '' : '')

  return (
    <main className="nadia-stage">
      <div className="stage-photo" aria-hidden="true" />
      <video ref={videoRef} className={`stage-video ${faceOnline ? 'is-visible' : ''}`} autoPlay playsInline muted aria-hidden="true" tabIndex={-1} />
      <audio ref={simliAudioRef} autoPlay playsInline className="sr-only" />
      {status === 'Offline' && <div className="offline-notice" role="status">{faceNotice || 'Face unavailable — chat and voice are ready.'}</div>}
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
                  <button className="account-menu-item" type="button" role="menuitem" onClick={() => { setAccountMenuOpen(false); void signOut() }}>Sign out</button>
                </div>
              )}
            </div>
          ) : (
            <button className="account-button" type="button" onClick={() => void signIn('google')}>Sign in</button>
          )}
          <button className={`cc-button ${captionsOn ? 'cc-active' : ''}`} type="button" onClick={() => setCaptionsOn((value) => !value)} aria-pressed={captionsOn} aria-label={captionsOn ? 'Turn captions off' : 'Turn captions on'}>
            <Captions aria-hidden="true" />
            <span>CC</span>
          </button>
        </div>
      </header>

      <section className="stage-content" aria-label="Conversation with Nadia">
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
        <div className="conversation-controls">
          {captionsOn && visibleCaption && <div className="caption-box" aria-live="polite" aria-atomic="true"><CaptionText text={visibleCaption} /></div>}
          {(replyChoices.length > 0 || derivedActions.length > 0 || showStaticSuggestions) && (
            <div className="suggestions" aria-label="Suggested questions">
              {replyChoices.map((choice) => choice.url
                ? <a key={choice.label} className="suggestion-chip suggestion-chip-link" href={choice.url} target="_blank" rel="noreferrer">{choice.label}</a>
                : <button key={choice.label} type="button" className="suggestion-chip" disabled={isThinking} onClick={() => void sendMessage(choice.message ?? choice.label)}>{choice.label}</button>)}
              {derivedActions.map((action) => action.kind === 'link'
                ? <a key={action.url} className="suggestion-chip suggestion-chip-link" href={action.url} target="_blank" rel="noreferrer">{action.label}</a>
                : <button key={action.text} type="button" className="suggestion-chip" onClick={() => void copyAction(action.text)}>{copiedAction === action.text ? <><Check aria-hidden="true" /> Copied</> : <><Copy aria-hidden="true" /> {action.label}</>}</button>)}
              {showStaticSuggestions && orderedSuggestions.map((suggestion) => <button key={suggestion.label} type="button" className={`suggestion-chip ${suggestion.os && suggestion.os === visitorOs ? 'suggestion-chip-detected' : ''}`} disabled={isThinking} onClick={() => void sendMessage(suggestion.message)}>{suggestion.label}</button>)}
            </div>
          )}
          <div className="voice-controls">
            <div className={`voice-bars ${isThinking ? 'bars-thinking' : ''} ${isSpeaking ? 'bars-speaking' : ''}`} role="img" aria-label={isListening ? 'Listening to your voice' : isThinking ? 'Nadia is thinking' : isSpeaking ? 'Nadia is speaking' : 'Voice activity indicator'}>
              {bars.map((level, index) => <span key={index} style={{ '--bar-level': level, '--bar-index': index } as React.CSSProperties} />)}
            </div>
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
            <span className="voice-hint" aria-live="polite">{isListening ? 'Listening' : isThinking ? 'Thinking' : isSpeaking ? 'Speaking' : 'Hold to talk'}</span>
            {isSpeaking && <Volume2 className="speaking-icon" aria-hidden="true" />}
          </div>
          <form className="text-composer" onSubmit={submitText}>
            <label className="sr-only" htmlFor="nadia-question">Ask Nadia anything</label>
            <input id="nadia-question" value={input} onChange={(event) => setInput(event.target.value)} placeholder="Ask Nadia anything..." maxLength={2000} disabled={isThinking} />
            <button type="submit" disabled={!input.trim() || isThinking} aria-label="Send message"><ArrowUp aria-hidden="true" /></button>
          </form>
        </div>
      </section>
      {session?.user && <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />}
    </main>
  )
}
