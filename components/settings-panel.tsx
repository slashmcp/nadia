'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Loader2, X } from 'lucide-react'
import type { McpServerEntry, PersonProfile } from '@/lib/person'
import { MCP_PICKS, type McpPick } from '@/lib/mcp-picks'
import { FACE_OPTIONS, VOICE_OPTIONS } from '@/lib/profile-options'

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

/**
 * A server row as edited in the panel: the profile entry (masked
 * token ref only) plus, optionally, a freshly typed raw token. The
 * raw value rides in component state only until the save lands — the
 * profile route stores it encrypted and answers with the ref, and the
 * panel drops its copy either way.
 */
type McpServerDraft = McpServerEntry & { token?: string }

/** The pick (if any) whose hosted endpoint matches a URL — used to show a server's token field and guidance. */
function pickForUrl(url: string): McpPick | undefined {
  const normalized = url.trim()
  return MCP_PICKS.find((pick) => pick.kind === 'remote' && pick.url === normalized)
}

interface SettingsPanelProps {
  open: boolean
  onClose: () => void
}

/** Business-calendar state from GET /api/profile — present only for the owner (counts/labels only, never token material). */
interface HouseCalendarState {
  isOwner: boolean
  configured: boolean
  connected: boolean
  needsReconnect: boolean
  accountLabel: string | null
}

/** Free-tier state from GET /api/profile (counts only — never key material). */
interface ProfileUsage {
  freeTierLimit: number
  houseRepliesUsed: number
  houseRepliesLeft: number
  otariKeyOnFile: boolean
  lastMintFailedAt: string | null
}

function keyRefLabel(ref: string | null): string {
  if (!ref) return 'not set'
  const suffix = ref.startsWith('set:') ? ref.slice(4) : ''
  return suffix ? `••••${suffix}` : 'set'
}

export function SettingsPanel({ open, onClose }: SettingsPanelProps) {
  const [profile, setProfile] = useState<PersonProfile | null>(null)
  const [usage, setUsage] = useState<ProfileUsage | null>(null)
  const [loadError, setLoadError] = useState('')
  const [simliKeyInput, setSimliKeyInput] = useState('')
  const [otariKeyInput, setOtariKeyInput] = useState('')
  const [elevenlabsKeyInput, setElevenlabsKeyInput] = useState('')
  const [openaiKeyInput, setOpenaiKeyInput] = useState('')
  const [geminiKeyInput, setGeminiKeyInput] = useState('')
  const [anthropicKeyInput, setAnthropicKeyInput] = useState('')
  const [clearSimliKey, setClearSimliKey] = useState(false)
  const [clearOtariKey, setClearOtariKey] = useState(false)
  const [clearElevenlabsKey, setClearElevenlabsKey] = useState(false)
  const [clearOpenaiKey, setClearOpenaiKey] = useState(false)
  const [clearGeminiKey, setClearGeminiKey] = useState(false)
  const [clearAnthropicKey, setClearAnthropicKey] = useState(false)
  const [mcpServers, setMcpServers] = useState<McpServerDraft[]>([])
  const [memoryMd, setMemoryMd] = useState('')
  const [mcpName, setMcpName] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [mcpTokenInput, setMcpTokenInput] = useState('')
  const [mcpTokenEdits, setMcpTokenEdits] = useState<Record<string, string>>({})
  const [mcpTokenClears, setMcpTokenClears] = useState<string[]>([])
  const [mcpOAuthClears, setMcpOAuthClears] = useState<string[]>([])
  const [oauthBusyUrl, setOAuthBusyUrl] = useState('')
  const [oauthError, setOAuthError] = useState('')
  const [oauthNote, setOAuthNote] = useState('')
  const [houseCalendar, setHouseCalendar] = useState<HouseCalendarState | null>(null)
  const [houseBusy, setHouseBusy] = useState(false)
  const [houseError, setHouseError] = useState('')
  const [houseNote, setHouseNote] = useState('')
  const mcpTokenRef = useRef<HTMLInputElement>(null)
  const [customVoiceInput, setCustomVoiceInput] = useState('')
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setProfile(null)
    setUsage(null)
    setLoadError('')
    setSaveState('idle')
    setSaveError('')
    setSimliKeyInput('')
    setOtariKeyInput('')
    setElevenlabsKeyInput('')
    setOpenaiKeyInput('')
    setGeminiKeyInput('')
    setAnthropicKeyInput('')
    setClearSimliKey(false)
    setClearOtariKey(false)
    setClearElevenlabsKey(false)
    setClearOpenaiKey(false)
    setClearGeminiKey(false)
    setClearAnthropicKey(false)
    setMcpServers([])
    setMemoryMd('')
    setMcpName('')
    setMcpUrl('')
    setMcpTokenInput('')
    setMcpTokenEdits({})
    setMcpTokenClears([])
    setMcpOAuthClears([])
    setOAuthBusyUrl('')
    setOAuthError('')
    setOAuthNote('')
    setHouseCalendar(null)
    setHouseBusy(false)
    setHouseError('')
    setHouseNote('')
    // Landing back from a sign-in (the OAuth callback redirects here
    // with the outcome in the URL): say plainly what happened, then
    // scrub the parameters so a reload does not repeat the note.
    const landing = new URLSearchParams(window.location.search)
    const landed = landing.get('mcpOAuth')
    if (landed) {
      const landedServer = landing.get('server') || 'That server'
      if (landed === 'connected') setOAuthNote(`${landedServer} is connected.`)
      else if (landed === 'denied') setOAuthError('The sign-in was cancelled at the service — nothing was connected.')
      else if (landed === 'expired') setOAuthError('That sign-in link expired — tap Connect to try again.')
      else setOAuthError('The sign-in did not finish — tap Connect to try again.')
      window.history.replaceState(null, '', window.location.pathname)
    }
    // Landing back from the business-calendar connect (its callback
    // redirects here the same way): same plain-language treatment.
    const houseLanded = landing.get('houseCalendar')
    if (houseLanded) {
      if (houseLanded === 'connected') setHouseNote('Your calendar is connected — Nadia can book appointments into it.')
      else if (houseLanded === 'denied') setHouseError('The calendar sign-in was cancelled at Google — nothing was connected.')
      else if (houseLanded === 'expired') setHouseError('That calendar sign-in link expired — tap Connect to try again.')
      else setHouseError('The calendar sign-in did not finish — tap Connect to try again.')
      window.history.replaceState(null, '', window.location.pathname)
    }
    setCustomVoiceInput('')
    void (async () => {
      try {
        const response = await fetch('/api/profile')
        const data = await response.json()
        if (!response.ok || !data.profile) throw new Error(data.error || 'Settings are unavailable right now.')
        if (!cancelled) {
          setProfile(data.profile as PersonProfile)
          setMcpServers((data.profile as PersonProfile).mcpServers ?? [])
          if (typeof data.memoryMd === 'string') setMemoryMd(data.memoryMd)
          if (data.usage) setUsage(data.usage as ProfileUsage)
          if (data.houseCalendar) setHouseCalendar(data.houseCalendar as HouseCalendarState)
        }
      } catch (reason) {
        if (!cancelled) setLoadError(reason instanceof Error ? reason.message : 'Settings are unavailable right now.')
      }
    })()
    return () => { cancelled = true }
  }, [open ])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  useEffect(() => {
    if (saveState !== 'saved') return
    const timer = setTimeout(() => setSaveState('idle'), 2600)
    return () => clearTimeout(timer)
  }, [saveState])

  const update = useCallback((patch: Partial<PersonProfile>) => {
    setProfile((current) => (current ? { ...current, ...patch } : current))
    setSaveState('idle')
  }, [])

  const save = useCallback(async () => {
    if (!profile || saveState === 'saving') return
    setSaveState('saving')
    setSaveError('')
    // Server rows ride with their token operations: a freshly typed
    // token (from the add form or a row's replace field) is sent once
    // and stored encrypted server-side; a row marked for removal
    // sends an explicit null; untouched rows send only their masked
    // ref, which the server treats as "keep".
    const serverPayload = mcpServers.map((server) => {
      const entry: Record<string, unknown> = { name: server.name, url: server.url, addedAt: server.addedAt, tokenRef: server.tokenRef }
      const edit = mcpTokenEdits[server.url]?.trim()
      if (server.token) entry.token = server.token
      else if (edit) entry.token = edit
      else if (mcpTokenClears.includes(server.url)) entry.token = null
      // Disconnecting a sign-in rides as an explicit null, exactly
      // like a token removal; the tokens are deleted server-side.
      if (mcpOAuthClears.includes(server.url)) entry.oauth = null
      return entry
    })
    const patch: Record<string, unknown> = {
      faceId: profile.faceId,
      voiceId: profile.voiceId,
      brainPreference: profile.brainPreference,
      charterAdditions: profile.charterAdditions,
      memoryMd,
      mcpServers: serverPayload,
    }
    if (simliKeyInput.trim()) patch.simliKeyRef = simliKeyInput.trim()
    else if (clearSimliKey) patch.simliKeyRef = null
    if (otariKeyInput.trim()) patch.otariKeyRef = otariKeyInput.trim()
    else if (clearOtariKey) patch.otariKeyRef = null
    if (elevenlabsKeyInput.trim()) patch.elevenlabsKeyRef = elevenlabsKeyInput.trim()
    else if (clearElevenlabsKey) patch.elevenlabsKeyRef = null
    if (openaiKeyInput.trim()) patch.openaiKeyRef = openaiKeyInput.trim()
    else if (clearOpenaiKey) patch.openaiKeyRef = null
    if (geminiKeyInput.trim()) patch.geminiKeyRef = geminiKeyInput.trim()
    else if (clearGeminiKey) patch.geminiKeyRef = null
    if (anthropicKeyInput.trim()) patch.anthropicKeyRef = anthropicKeyInput.trim()
    else if (clearAnthropicKey) patch.anthropicKeyRef = null
    try {
      const response = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      })
      const data = await response.json()
      if (!response.ok || !data.profile) throw new Error(data.error || 'Could not save your settings.')
      setProfile(data.profile as PersonProfile)
      setMcpServers((data.profile as PersonProfile).mcpServers ?? [])
      setMcpTokenInput('')
      setMcpTokenEdits({})
      setMcpTokenClears([])
      setMcpOAuthClears([])
      if (typeof data.memoryMd === 'string') setMemoryMd(data.memoryMd)
      setSimliKeyInput('')
      setOtariKeyInput('')
      setElevenlabsKeyInput('')
      setOpenaiKeyInput('')
      setGeminiKeyInput('')
      setAnthropicKeyInput('')
      setClearSimliKey(false)
      setClearOtariKey(false)
      setClearElevenlabsKey(false)
      setClearOpenaiKey(false)
      setClearGeminiKey(false)
      setClearAnthropicKey(false)
      setSaveState('saved')
    } catch (reason) {
      setSaveState('error')
      setSaveError(reason instanceof Error ? reason.message : 'Could not save your settings.')
    }
  }, [profile, saveState, simliKeyInput, otariKeyInput, elevenlabsKeyInput, openaiKeyInput, geminiKeyInput, anthropicKeyInput, clearSimliKey, clearOtariKey, clearElevenlabsKey, clearOpenaiKey, clearGeminiKey, clearAnthropicKey, mcpServers, mcpTokenEdits, mcpTokenClears, mcpOAuthClears])

  const addMcpServer = useCallback(() => {
    const name = mcpName.trim()
    const url = mcpUrl.trim()
    if (!name || !url || mcpServers.length >= 16) return
    if (mcpServers.some((server) => server.url === url)) { setMcpName(''); setMcpUrl(''); setMcpTokenInput(''); return }
    const token = mcpTokenInput.trim()
    setMcpServers((current) => [...current, { name, url, addedAt: new Date().toISOString(), tokenRef: null, oauthRef: null, oauthAccount: null, oauthNeedsReconnect: false, ...(token ? { token } : {}) }])
    setMcpName('')
    setMcpUrl('')
    setMcpTokenInput('')
    setSaveState('idle')
  }, [mcpName, mcpUrl, mcpTokenInput, mcpServers])

  // Connect (or Reconnect) a sign-in server: ask the start route for
  // the provider's authorize URL and hand the browser to it. The
  // provider's page is where the person approves; the callback lands
  // them back here with the connection made (or a plain note why
  // not). A server whose provider offers no automatic registration
  // answers 422 and its message is shown as-is — honest, not faked.
  const connectOAuth = useCallback(async (server: { name: string; url: string }) => {
    if (oauthBusyUrl) return
    setOAuthBusyUrl(server.url)
    setOAuthError('')
    setOAuthNote('')
    try {
      const response = await fetch('/api/mcp-oauth/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: server.name, url: server.url }),
      })
      const data = await response.json()
      if (!response.ok || !data.authorizeUrl) throw new Error(data.error || 'Could not start that sign-in.')
      window.location.href = data.authorizeUrl as string
    } catch (reason) {
      setOAuthBusyUrl('')
      setOAuthError(reason instanceof Error ? reason.message : 'Could not start that sign-in.')
    }
  }, [oauthBusyUrl])

  // Connect (or Reconnect) the BUSINESS calendar — Will's own
  // Google Calendar, which Nadia books appointments into. Same shape
  // as an MCP sign-in (the start route answers Google's authorize
  // URL; approval happens on Google's page), but owner-only and
  // separate from the per-person servers above.
  const connectHouseCalendar = useCallback(async () => {
    if (houseBusy) return
    setHouseBusy(true)
    setHouseError('')
    setHouseNote('')
    try {
      const response = await fetch('/api/calendar-oauth/start', { method: 'POST' })
      const data = await response.json()
      if (!response.ok || !data.authorizeUrl) throw new Error(data.error || 'Could not start the calendar sign-in.')
      window.location.href = data.authorizeUrl as string
    } catch (reason) {
      setHouseBusy(false)
      setHouseError(reason instanceof Error ? reason.message : 'Could not start the calendar sign-in.')
    }
  }, [houseBusy])

  const disconnectHouseCalendar = useCallback(async () => {
    if (houseBusy) return
    setHouseBusy(true)
    setHouseError('')
    setHouseNote('')
    try {
      const response = await fetch('/api/calendar-oauth/disconnect', { method: 'POST' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not disconnect the calendar.')
      setHouseCalendar((current) => (current ? { ...current, connected: false, needsReconnect: false, accountLabel: null } : current))
      setHouseNote('Calendar disconnected — Nadia will take messages instead of booking.')
    } catch (reason) {
      setHouseError(reason instanceof Error ? reason.message : 'Could not disconnect the calendar.')
    } finally {
      setHouseBusy(false)
    }
  }, [houseBusy])

  // The add form's token field follows the URL: when it matches a
  // token-based pick (typed by hand or filled by tapping the pick),
  // the field and that pick's guidance appear.
  const formPick = pickForUrl(mcpUrl)
  const formTokenPick = formPick?.authToken ? formPick : undefined

  if (!open) return null

  const simliRef = clearSimliKey ? null : profile?.simliKeyRef ?? null
  const otariRef = clearOtariKey ? null : profile?.otariKeyRef ?? null
  const elevenlabsRef = clearElevenlabsKey ? null : profile?.elevenlabsKeyRef ?? null
  const openaiRef = clearOpenaiKey ? null : profile?.openaiKeyRef ?? null
  const geminiRef = clearGeminiKey ? null : profile?.geminiKeyRef ?? null
  const anthropicRef = clearAnthropicKey ? null : profile?.anthropicKeyRef ?? null

  return (
    <div className="settings-overlay">
      <button className="settings-backdrop" type="button" aria-label="Close settings" onClick={onClose} />
      <aside className="settings-panel" role="dialog" aria-modal="true" aria-label="Your Nadia settings">
        <header className="settings-panel-header">
          <div>
            <h2 className="settings-title">Your Nadia</h2>
            <p className="settings-subtitle">Everything here is yours alone.</p>
          </div>
          <button className="settings-close" type="button" onClick={onClose} aria-label="Close settings">
            <X aria-hidden="true" />
          </button>
        </header>

        {loadError ? (
          <p className="settings-note settings-note-error" role="alert">{loadError}</p>
        ) : !profile ? (
          <p className="settings-note settings-loading"><Loader2 className="settings-spin" aria-hidden="true" /> Loading your settings…</p>
        ) : (
          <div className="settings-body">
            <div className="env-list">
            <div className="env-row">
              <span className="env-key" id="settings-face-key">FACE_ID</span>
              <div className="env-value" role="radiogroup" aria-labelledby="settings-face-key">
                {FACE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={profile.faceId === option.id}
                    className={`env-chip ${profile.faceId === option.id ? 'env-chip-on' : ''}`}
                    onClick={() => update({ faceId: option.id })}
                  >
                    {option.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="env-row">
              <span className="env-key" id="settings-voice-key">VOICE_ID</span>
              <div className="env-value" role="radiogroup" aria-labelledby="settings-voice-key">
                {VOICE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={profile.voiceId === option.id}
                    className={`env-chip ${profile.voiceId === option.id ? 'env-chip-on' : ''}`}
                    onClick={() => update({ voiceId: option.id })}
                  >
                    {option.name}
                  </button>
                ))}
                {!VOICE_OPTIONS.some((option) => option.id === profile.voiceId) && (
                  <span className="env-chip env-chip-on env-mono" role="radio" aria-checked="true">{profile.voiceId}</span>
                )}
              </div>
              <p className="env-hint">Kokoro Heart is free. Any ElevenLabs voice works once ELEVENLABS_API_KEY is set.</p>
            </div>

            {elevenlabsRef && (
              <div className="env-row">
                <label className="env-key" htmlFor="settings-custom-voice">ELEVENLABS_VOICE</label>
                <div className="env-value">
                  <input
                    id="settings-custom-voice"
                    className="env-input env-mono"
                    type="text"
                    autoComplete="off"
                    placeholder="voice name or ID"
                    value={customVoiceInput}
                    onChange={(event) => setCustomVoiceInput(event.target.value)}
                  />
                  <button
                    className="settings-link-button"
                    type="button"
                    disabled={!customVoiceInput.trim()}
                    onClick={() => { update({ voiceId: customVoiceInput.trim() }); setCustomVoiceInput('') }}
                  >
                    Use
                  </button>
                </div>
              </div>
            )}

            <div className="env-row">
              <span className="env-key">
                <label htmlFor="settings-simli-key">SIMLI_API_KEY</label>
                {profile.simliKeyRef && !clearSimliKey && (
                  <button className="settings-link-button" type="button" onClick={() => { setClearSimliKey(true); setSimliKeyInput(''); setSaveState('idle') }}>Remove</button>
                )}
              </span>
              <div className="env-value">
                <span className="env-state">{clearSimliKey ? 'will be removed on save' : keyRefLabel(simliRef)}</span>
                <input
                  id="settings-simli-key"
                  className="env-input"
                  type="password"
                  autoComplete="off"
                  placeholder={simliRef ? 'paste to replace' : 'paste key'}
                  value={simliKeyInput}
                  onChange={(event) => { setSimliKeyInput(event.target.value); setClearSimliKey(false); setSaveState('idle') }}
                />
              </div>
              {!simliRef && <p className="env-hint">Your own face session. <a className="settings-key-link" href="https://app.simli.com" target="_blank" rel="noreferrer">Get one</a></p>}
              {simliRef && usage?.lastMintFailedAt && !clearSimliKey && <p className="env-hint">Last face check failed — paste a fresh key.</p>}
            </div>

            <div className="env-row">
              <span className="env-key" id="settings-brain-key">Run Nadia on</span>
              <div className="env-value" role="radiogroup" aria-labelledby="settings-brain-key">
                <button
                  type="button"
                  role="radio"
                  aria-checked={profile.brainPreference !== 'mine'}
                  className={`env-chip ${profile.brainPreference !== 'mine' ? 'env-chip-on' : ''}`}
                  onClick={() => update({ brainPreference: 'house' })}
                >
                  Free house service
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={profile.brainPreference === 'mine'}
                  className={`env-chip ${profile.brainPreference === 'mine' ? 'env-chip-on' : ''}`}
                  onClick={() => update({ brainPreference: 'mine' })}
                >
                  My key
                </button>
              </div>
              <p className="env-hint">
                {profile.brainPreference === 'mine'
                  ? 'Your own LLM key below runs her chat, unmetered. If it ever fails, the free house service answers instead.'
                  : 'The free house service runs her chat. Keys below stay unused until you switch to My key.'}
              </p>
            </div>

            <div className="env-row">
              <span className="env-key">
                <label htmlFor="settings-openai-key">OPENAI_API_KEY</label>
                {profile.openaiKeyRef && !clearOpenaiKey && (
                  <button className="settings-link-button" type="button" onClick={() => { setClearOpenaiKey(true); setOpenaiKeyInput(''); setSaveState('idle') }}>Remove</button>
                )}
              </span>
              <div className="env-value">
                <span className="env-state">{clearOpenaiKey ? 'will be removed on save' : keyRefLabel(openaiRef)}</span>
                <input
                  id="settings-openai-key"
                  className="env-input"
                  type="password"
                  autoComplete="off"
                  placeholder={openaiRef ? 'paste to replace' : 'paste key'}
                  value={openaiKeyInput}
                  onChange={(event) => { setOpenaiKeyInput(event.target.value); setClearOpenaiKey(false); setSaveState('idle') }}
                />
              </div>
              {!openaiRef && <p className="env-hint">Her brain, on your OpenAI account. <a className="settings-key-link" href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">Get one</a></p>}
            </div>

            <div className="env-row">
              <span className="env-key">
                <label htmlFor="settings-gemini-key">GEMINI_API_KEY</label>
                {profile.geminiKeyRef && !clearGeminiKey && (
                  <button className="settings-link-button" type="button" onClick={() => { setClearGeminiKey(true); setGeminiKeyInput(''); setSaveState('idle') }}>Remove</button>
                )}
              </span>
              <div className="env-value">
                <span className="env-state">{clearGeminiKey ? 'will be removed on save' : keyRefLabel(geminiRef)}</span>
                <input
                  id="settings-gemini-key"
                  className="env-input"
                  type="password"
                  autoComplete="off"
                  placeholder={geminiRef ? 'paste to replace' : 'paste key'}
                  value={geminiKeyInput}
                  onChange={(event) => { setGeminiKeyInput(event.target.value); setClearGeminiKey(false); setSaveState('idle') }}
                />
              </div>
              {!geminiRef && <p className="env-hint">Her brain, on your Google AI account. <a className="settings-key-link" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Get one</a></p>}
            </div>

            <div className="env-row">
              <span className="env-key">
                <label htmlFor="settings-anthropic-key">ANTHROPIC_API_KEY</label>
                {profile.anthropicKeyRef && !clearAnthropicKey && (
                  <button className="settings-link-button" type="button" onClick={() => { setClearAnthropicKey(true); setAnthropicKeyInput(''); setSaveState('idle') }}>Remove</button>
                )}
              </span>
              <div className="env-value">
                <span className="env-state">{clearAnthropicKey ? 'will be removed on save' : keyRefLabel(anthropicRef)}</span>
                <input
                  id="settings-anthropic-key"
                  className="env-input"
                  type="password"
                  autoComplete="off"
                  placeholder={anthropicRef ? 'paste to replace' : 'paste key'}
                  value={anthropicKeyInput}
                  onChange={(event) => { setAnthropicKeyInput(event.target.value); setClearAnthropicKey(false); setSaveState('idle') }}
                />
              </div>
              {!anthropicRef && <p className="env-hint">Her brain, on your Anthropic account. <a className="settings-key-link" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">Get one</a></p>}
            </div>

            <div className="env-row">
              <span className="env-key">
                <label htmlFor="settings-otari-key">OTARI_API_KEY</label>
                {profile.otariKeyRef && !clearOtariKey && (
                  <button className="settings-link-button" type="button" onClick={() => { setClearOtariKey(true); setOtariKeyInput(''); setSaveState('idle') }}>Remove</button>
                )}
              </span>
              <div className="env-value">
                <span className="env-state">{clearOtariKey ? 'will be removed on save' : keyRefLabel(otariRef)}</span>
                <input
                  id="settings-otari-key"
                  className="env-input"
                  type="password"
                  autoComplete="off"
                  placeholder={otariRef ? 'paste to replace' : 'paste key'}
                  value={otariKeyInput}
                  onChange={(event) => { setOtariKeyInput(event.target.value); setClearOtariKey(false); setSaveState('idle') }}
                />
              </div>
              <p className="env-hint">
                {usage
                  ? (otariRef && usage.houseRepliesLeft <= 0 ? 'Running on your key.' : `Free replies left: ${usage.houseRepliesLeft} / ${usage.freeTierLimit} this month.`)
                  : 'Takes over when the free replies run out.'}
                {!otariRef && <> <a className="settings-key-link" href="https://otari.ai" target="_blank" rel="noreferrer">Get one</a></>}
              </p>
            </div>

            <div className="env-row">
              <span className="env-key">
                <label htmlFor="settings-elevenlabs-key">ELEVENLABS_API_KEY</label>
                {profile.elevenlabsKeyRef && !clearElevenlabsKey && (
                  <button className="settings-link-button" type="button" onClick={() => { setClearElevenlabsKey(true); setElevenlabsKeyInput(''); setSaveState('idle') }}>Remove</button>
                )}
              </span>
              <div className="env-value">
                <span className="env-state">{clearElevenlabsKey ? 'will be removed on save' : keyRefLabel(elevenlabsRef)}</span>
                <input
                  id="settings-elevenlabs-key"
                  className="env-input"
                  type="password"
                  autoComplete="off"
                  placeholder={elevenlabsRef ? 'paste to replace' : 'paste key'}
                  value={elevenlabsKeyInput}
                  onChange={(event) => { setElevenlabsKeyInput(event.target.value); setClearElevenlabsKey(false); setSaveState('idle') }}
                />
              </div>
              {!elevenlabsRef && <p className="env-hint">Speech on your account, any voice. <a className="settings-key-link" href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noreferrer">Get one</a></p>}
            </div>

            <p className="env-hint">Keys are stored encrypted — only the last 4 digits ever show.</p>

            <div className="env-row">
              <span className="env-key" id="settings-mcp-key">MCP_SERVERS</span>
              <div className="env-value" aria-labelledby="settings-mcp-key">
                {oauthNote && <p className="settings-note">{oauthNote}</p>}
                {oauthError && <p className="settings-note settings-note-error" role="alert">{oauthError}</p>}
                {mcpServers.length === 0 ? (
                  <span className="env-state">none</span>
                ) : (
                  <ul className="env-mcp-list">
                    {mcpServers.map((server) => {
                      const pick = pickForUrl(server.url)
                      const clearing = mcpTokenClears.includes(server.url)
                      const oauthClearing = mcpOAuthClears.includes(server.url)
                      const showToken = Boolean(server.token) || Boolean(server.tokenRef) || Boolean(pick?.authToken)
                      const showOAuth = Boolean(pick?.oauth) || Boolean(server.oauthRef)
                      return (
                        <li key={server.url} className="env-mcp-item">
                          <span className="env-mono">{server.name} = {server.url}</span>
                          <button className="settings-link-button" type="button" onClick={() => { setMcpServers((current) => current.filter((item) => item.url !== server.url)); setSaveState('idle') }}>Remove</button>
                          {showToken && (
                            <div className="env-mcp-token">
                              <span className="env-state">
                                {server.token
                                  ? 'a token will be saved with this server'
                                  : clearing
                                    ? 'token will be removed on save'
                                    : server.tokenRef
                                      ? `token ${keyRefLabel(server.tokenRef)}`
                                      : 'no token yet — this server cannot connect without one'}
                              </span>
                              {!server.token && (
                                <input
                                  className="env-input"
                                  type="password"
                                  autoComplete="off"
                                  aria-label={`${server.name} token`}
                                  placeholder={server.tokenRef ? 'paste to replace' : 'paste token'}
                                  value={mcpTokenEdits[server.url] ?? ''}
                                  onChange={(event) => {
                                    setMcpTokenEdits((current) => ({ ...current, [server.url]: event.target.value }))
                                    if (event.target.value) setMcpTokenClears((current) => current.filter((url) => url !== server.url))
                                    setSaveState('idle')
                                  }}
                                />
                              )}
                              {server.tokenRef && !server.token && (clearing ? (
                                <button className="settings-link-button" type="button" onClick={() => { setMcpTokenClears((current) => current.filter((url) => url !== server.url)); setSaveState('idle') }}>Keep token</button>
                              ) : (
                                <button className="settings-link-button" type="button" onClick={() => { setMcpTokenClears((current) => [...current, server.url]); setMcpTokenEdits((current) => ({ ...current, [server.url]: '' })); setSaveState('idle') }}>Remove token</button>
                              ))}
                              {pick?.authToken && !server.tokenRef && !server.token && (
                                <p className="env-hint">{pick.tokenGuidance} <a className="settings-key-link" href={pick.tokenLink} target="_blank" rel="noreferrer">Create the token</a></p>
                              )}
                            </div>
                          )}
                          {showOAuth && (
                            <div className="env-mcp-token">
                              {server.oauthRef && !oauthClearing ? (
                                <>
                                  <span className="env-state">
                                    {server.oauthNeedsReconnect
                                      ? 'sign-in expired — reconnect to use it'
                                      : `connected${server.oauthAccount ? ` as ${server.oauthAccount}` : ''} with a sign-in`}
                                  </span>
                                  {server.oauthNeedsReconnect ? (
                                    <button className="settings-link-button" type="button" disabled={oauthBusyUrl === server.url} onClick={() => void connectOAuth(server)}>
                                      {oauthBusyUrl === server.url ? 'Opening…' : 'Reconnect'}
                                    </button>
                                  ) : (
                                    <button className="settings-link-button" type="button" onClick={() => { setMcpOAuthClears((current) => [...current, server.url]); setSaveState('idle') }}>Disconnect</button>
                                  )}
                                </>
                              ) : oauthClearing ? (
                                <>
                                  <span className="env-state">sign-in will be disconnected on save</span>
                                  <button className="settings-link-button" type="button" onClick={() => { setMcpOAuthClears((current) => current.filter((url) => url !== server.url)); setSaveState('idle') }}>Keep connection</button>
                                </>
                              ) : (
                                <>
                                  <span className="env-state">not connected — sign in to use it</span>
                                  <button className="settings-link-button" type="button" disabled={oauthBusyUrl === server.url} onClick={() => void connectOAuth(server)}>
                                    {oauthBusyUrl === server.url ? 'Opening…' : 'Connect'}
                                  </button>
                                  {pick?.oauth && <p className="env-hint">You approve the connection on {pick.name}&rsquo;s own page — Nadia never sees your password.</p>}
                                </>
                              )}
                            </div>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
                <input
                  id="settings-mcp-name"
                  className="env-input"
                  type="text"
                  autoComplete="off"
                  maxLength={40}
                  placeholder="name"
                  aria-label="MCP server name"
                  value={mcpName}
                  onChange={(event) => setMcpName(event.target.value)}
                />
                <input
                  id="settings-mcp-url"
                  className="env-input env-mono"
                  type="url"
                  autoComplete="off"
                  placeholder="https://…"
                  aria-label="MCP server URL"
                  value={mcpUrl}
                  onChange={(event) => setMcpUrl(event.target.value)}
                />
                {formPick?.oauth && (
                  <p className="env-hint">{formPick.name} connects with a sign-in: add it, then tap Connect on its row — you approve on {formPick.name}&rsquo;s own page.</p>
                )}
                {formTokenPick && (
                  <>
                    <input
                      ref={mcpTokenRef}
                      id="settings-mcp-token"
                      className="env-input"
                      type="password"
                      autoComplete="off"
                      placeholder={`${formTokenPick.name} token`}
                      aria-label={`${formTokenPick.name} token`}
                      value={mcpTokenInput}
                      onChange={(event) => { setMcpTokenInput(event.target.value); setSaveState('idle') }}
                    />
                    <p className="env-hint">{formTokenPick.tokenGuidance} <a className="settings-key-link" href={formTokenPick.tokenLink} target="_blank" rel="noreferrer">Create the token</a></p>
                  </>
                )}
                <button className="settings-link-button" type="button" disabled={!mcpName.trim() || !mcpUrl.trim() || mcpServers.length >= 16} onClick={addMcpServer}>Add</button>
                <div className="env-mcp-picks">
                  <p className="env-hint">No URL in hand? Popular picks — tap a hosted one to fill in the fields above:</p>
                  <ul className="env-mcp-pick-list">
                    {MCP_PICKS.map((pick) => (
                      <li key={pick.name}>
                        {pick.kind === 'remote' ? (
                          <button
                            className="env-mcp-pick"
                            type="button"
                            disabled={mcpServers.some((server) => server.url === pick.url) || mcpServers.length >= 16}
                            onClick={() => {
                              setMcpName(pick.name)
                              setMcpUrl(pick.url ?? '')
                              setSaveState('idle')
                              // A token-based pick's next step is its token
                              // field — put the cursor there.
                              if (pick.authToken) requestAnimationFrame(() => mcpTokenRef.current?.focus())
                            }}
                          >
                            <span className="env-mono">{pick.name}</span>
                            <span className="env-mcp-pick-desc">{pick.description}{pick.authToken ? ' Connects with a token you paste here in Settings.' : pick.oauth ? ' Connects with a sign-in — tap Connect here in Settings.' : ''}</span>
                          </button>
                        ) : (
                          <a className="env-mcp-pick" href={pick.link} target="_blank" rel="noreferrer">
                            <span className="env-mono">{pick.name}</span>
                            <span className="env-mcp-pick-desc">{pick.description} Runs locally: {pick.installHint}</span>
                          </a>
                        )}
                      </li>
                    ))}
                  </ul>
                  <p className="env-hint">Token-based picks connect with a token pasted here in Settings — stored encrypted, never typed in chat. Sign-in picks connect with the Connect button on their row. Slack and Asana cannot connect yet — they need an app registered with the service first. DeepWiki works right away.</p>
                </div>
              </div>
              <p className="env-hint">Remote https servers she can call from chat.</p>
            </div>

            {houseCalendar?.isOwner && (
              <div className="env-row">
                <span className="env-key">BUSINESS_CALENDAR</span>
                <div className="env-mcp-token">
                  {houseCalendar.connected ? (
                    <>
                      <span className="env-state">
                        connected{houseCalendar.accountLabel ? ` as ${houseCalendar.accountLabel}` : ''} — Nadia books appointments into this calendar
                      </span>
                      <button className="settings-link-button" type="button" disabled={houseBusy} onClick={() => void disconnectHouseCalendar()}>
                        {houseBusy ? 'Working…' : 'Disconnect'}
                      </button>
                    </>
                  ) : houseCalendar.needsReconnect ? (
                    <>
                      <span className="env-state">sign-in expired — reconnect so Nadia can book again</span>
                      <button className="settings-link-button" type="button" disabled={houseBusy} onClick={() => void connectHouseCalendar()}>
                        {houseBusy ? 'Opening…' : 'Reconnect'}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="env-state">
                        {houseCalendar.configured
                          ? 'not connected — visitors can only leave messages until you connect it'
                          : 'not set up on the server yet — the Google Calendar client is missing'}
                      </span>
                      {houseCalendar.configured && (
                        <button className="settings-link-button" type="button" disabled={houseBusy} onClick={() => void connectHouseCalendar()}>
                          {houseBusy ? 'Opening…' : 'Connect'}
                        </button>
                      )}
                    </>
                  )}
                  {houseNote && <p className="env-hint">{houseNote}</p>}
                  {houseError && <p className="env-hint" role="alert">{houseError}</p>}
                  <p className="env-hint">Your own Google Calendar — you approve the connection on Google&rsquo;s page, and Nadia never sees your password. Visitors book into it through her; they connect nothing.</p>
                </div>
              </div>
            )}

            <div className="env-row">
              <label className="env-key" htmlFor="settings-memory">MEMORY_MD</label>
              <textarea
                id="settings-memory"
                className="settings-textarea"
                rows={4}
                maxLength={8000}
                placeholder="Nothing remembered yet."
                value={memoryMd}
                onChange={(event) => { setMemoryMd(event.target.value); setSaveState('idle') }}
              />
              <p className="env-hint">She only adds what you approve in chat. A line you delete is gone.</p>
            </div>

            <div className="env-row">
              <label className="env-key" htmlFor="settings-charter">CHARTER_ADDITIONS</label>
              <textarea
                id="settings-charter"
                className="settings-textarea"
                rows={3}
                maxLength={4000}
                placeholder="e.g. Always greet me with the day&rsquo;s first task."
                value={profile.charterAdditions}
                onChange={(event) => update({ charterAdditions: event.target.value })}
              />
              <p className="env-hint">Your instructions, layered on her charter — they extend it, never weaken it.</p>
            </div>
            </div>

            <footer className="settings-footer">
              {saveState === 'error' && <span className="settings-save-error" role="alert">{saveError}</span>}
              <button className="settings-save" type="button" onClick={() => void save()} disabled={saveState === 'saving'}>
                {saveState === 'saving' ? (
                  <><Loader2 className="settings-spin" aria-hidden="true" /> Saving…</>
                ) : saveState === 'saved' ? (
                  <><Check aria-hidden="true" /> Saved ✓</>
                ) : (
                  'Save settings'
                )}
              </button>
            </footer>
          </div>
        )}
      </aside>
    </div>
  )
}
