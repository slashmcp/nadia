'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Loader2, X } from 'lucide-react'
import type { McpServerEntry, PersonProfile } from '@/lib/person'
import { MCP_PICKS, type McpPick } from '@/lib/mcp-picks'
import { FACE_OPTIONS, VOICE_OPTIONS } from '@/lib/profile-options'
import {
  BROWSER_LLM_PRESETS,
  getLlmPreset,
  type BrowserLlmProviderId,
} from '@/lib/llm-providers'
import {
  clearBrowserLlmKey,
  getBrowserLlmState,
  saveBrowserLlmKey,
  setBrowserLlmMode,
  validateBrowserLlmKey,
  type BrowserLlmState,
} from '@/lib/browser-llm'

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
  signedIn: boolean
  onSignIn?: () => void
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
}

function keyRefLabel(ref: string | null): string {
  if (!ref) return 'not set'
  const suffix = ref.startsWith('set:') ? ref.slice(4) : ''
  return suffix ? `••••${suffix}` : 'set'
}

function browserKeyLabel(apiKey: string): string {
  const trimmed = apiKey.trim()
  if (!trimmed) return 'not set'
  const suffix = trimmed.length >= 4 ? trimmed.slice(-4) : ''
  return suffix ? `••••${suffix} (this browser session)` : 'set (this browser session)'
}

export function SettingsPanel({ open, signedIn, onSignIn, onClose }: SettingsPanelProps) {
  const [profile, setProfile] = useState<PersonProfile | null>(null)
  const [usage, setUsage] = useState<ProfileUsage | null>(null)
  const [loadError, setLoadError] = useState('')
  const [browserLlm, setBrowserLlm] = useState<BrowserLlmState>({
    mode: 'house',
    provider: 'otari',
    apiKey: '',
    customBaseUrl: '',
    customModel: '',
  })
  const [byokProvider, setByokProvider] = useState<BrowserLlmProviderId>('otari')
  const [byokKeyInput, setByokKeyInput] = useState('')
  const [byokCustomBaseUrl, setByokCustomBaseUrl] = useState('')
  const [byokCustomModel, setByokCustomModel] = useState('')
  const [byokBusy, setByokBusy] = useState(false)
  const [byokError, setByokError] = useState('')
  const [byokNote, setByokNote] = useState('')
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
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const localState = getBrowserLlmState()
    setBrowserLlm(localState)
    setByokProvider(localState.provider)
    setByokKeyInput('')
    setByokCustomBaseUrl(localState.customBaseUrl)
    setByokCustomModel(localState.customModel)
    setByokBusy(false)
    setByokError('')
    setByokNote('')
    setProfile(null)
    setUsage(null)
    setLoadError('')
    setSaveState('idle')
    setSaveError('')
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
    if (!signedIn) return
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
  }, [open, signedIn])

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

  const applyBrowserKey = useCallback(async () => {
    const candidateKey = byokKeyInput.trim()
    if (!candidateKey || byokBusy) return false
    setByokBusy(true)
    setByokError('')
    setByokNote('')
    const verdict = await validateBrowserLlmKey({
      provider: byokProvider,
      apiKey: candidateKey,
      customBaseUrl: byokCustomBaseUrl,
      customModel: byokCustomModel,
    })
    setByokBusy(false)
    if (!verdict.ok) {
      setByokError(verdict.error)
      return false
    }
    const saved = saveBrowserLlmKey({
      provider: byokProvider,
      apiKey: candidateKey,
      customBaseUrl: byokCustomBaseUrl,
      customModel: byokCustomModel,
      mode: 'mine',
    })
    setBrowserLlm(saved)
    setByokKeyInput('')
    setByokNote('Checked directly with the provider — active in this browser session only.')
    if (!signedIn) onClose()
    return true
  }, [byokBusy, byokCustomBaseUrl, byokCustomModel, byokKeyInput, byokProvider, onClose, signedIn])

  const removeBrowserKey = useCallback(() => {
    clearBrowserLlmKey()
    setBrowserLlm(getBrowserLlmState())
    setByokKeyInput('')
    setByokError('')
    setByokNote('Removed from this browser. Back on the free house service.')
  }, [])

  const save = useCallback(async () => {
    if (!profile || saveState === 'saving') return
    setSaveState('saving')
    setSaveError('')
    // If a visitor pasted a personal LLM key without clicking "Use in
    // this browser" first, validate and store it strictly in browser
    // memory/sessionStorage — never in the PUT /api/profile request.
    if (byokKeyInput.trim()) {
      const ok = await applyBrowserKey()
      if (!ok) {
        setSaveState('error')
        setSaveError('Fix your browser key above or clear the field before saving.')
        return
      }
    }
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
      charterAdditions: profile.charterAdditions,
      memoryMd,
      mcpServers: serverPayload,
    }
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
      setSaveState('saved')
    } catch (reason) {
      setSaveState('error')
      setSaveError(reason instanceof Error ? reason.message : 'Could not save your settings.')
    }
  }, [applyBrowserKey, byokKeyInput, memoryMd, profile, saveState, mcpServers, mcpTokenEdits, mcpTokenClears, mcpOAuthClears])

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

  const activePreset = byokProvider !== 'custom' ? getLlmPreset(byokProvider) : null
  const hasBrowserKey = Boolean(browserLlm.apiKey.trim())

  const browserKeySection = (
    <>
      <div className="env-row">
        <span className="env-key" id="settings-brain-key">Run Nadia on</span>
        <div className="env-value" role="radiogroup" aria-labelledby="settings-brain-key">
          <button
            type="button"
            role="radio"
            aria-checked={browserLlm.mode !== 'mine'}
            className={`env-chip ${browserLlm.mode !== 'mine' ? 'env-chip-on' : ''}`}
            onClick={() => {
              setBrowserLlmMode('house')
              setBrowserLlm(getBrowserLlmState())
              setByokError('')
              setByokNote('')
            }}
          >
            Free house service
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={browserLlm.mode === 'mine'}
            className={`env-chip ${browserLlm.mode === 'mine' ? 'env-chip-on' : ''}`}
            onClick={() => {
              setBrowserLlmMode('mine')
              setBrowserLlm(getBrowserLlmState())
              setByokError('')
              setByokNote('')
            }}
          >
            My key
          </button>
        </div>
        <p className="env-hint">Your key stays in your browser and goes straight to the provider. Nadia never receives or stores it.</p>
        {signedIn && usage && (
          <p className="env-hint">Free replies left: {usage.houseRepliesLeft} / {usage.freeTierLimit} this month. Tool turns stay on the house service, and if your key fails, chat retries once on house.</p>
        )}
      </div>

      <div className="env-row">
        <span className="env-key" id="settings-byok-provider">LLM_PROVIDER</span>
        <div className="env-value" role="radiogroup" aria-labelledby="settings-byok-provider">
          {BROWSER_LLM_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={byokProvider === preset.id}
              className={`env-chip ${byokProvider === preset.id ? 'env-chip-on' : ''}`}
              onClick={() => { setByokProvider(preset.id); setByokError(''); setByokNote('') }}
            >
              {preset.label}
            </button>
          ))}
          <button
            type="button"
            role="radio"
            aria-checked={byokProvider === 'custom'}
            className={`env-chip ${byokProvider === 'custom' ? 'env-chip-on' : ''}`}
            onClick={() => { setByokProvider('custom'); setByokError(''); setByokNote('') }}
          >
            Custom
          </button>
        </div>
        {activePreset ? (
          <p className="env-hint">
            Endpoint: <span className="env-mono">{activePreset.baseUrl}</span> ({activePreset.model}).{' '}
            <a className="settings-key-link" href={activePreset.keyUrl} target="_blank" rel="noreferrer">Get a key</a>
          </p>
        ) : (
          <p className="env-hint">Any OpenAI-compatible HTTPS endpoint that allows browser CORS.</p>
        )}
      </div>

      {byokProvider === 'custom' && (
        <>
          <div className="env-row">
            <label className="env-key" htmlFor="settings-byok-base-url">ROUTER_BASE_URL</label>
            <div className="env-value">
              <input
                id="settings-byok-base-url"
                className="env-input env-mono"
                type="url"
                autoComplete="off"
                placeholder="https://api.example.com/v1"
                value={byokCustomBaseUrl}
                onChange={(event) => { setByokCustomBaseUrl(event.target.value); setByokError(''); setByokNote('') }}
              />
            </div>
          </div>
          <div className="env-row">
            <label className="env-key" htmlFor="settings-byok-model">ROUTER_MODEL</label>
            <div className="env-value">
              <input
                id="settings-byok-model"
                className="env-input env-mono"
                type="text"
                autoComplete="off"
                placeholder="model id"
                value={byokCustomModel}
                onChange={(event) => { setByokCustomModel(event.target.value); setByokError(''); setByokNote('') }}
              />
            </div>
          </div>
        </>
      )}

      <div className="env-row">
        <span className="env-key">
          <label htmlFor="settings-byok-key">BROWSER_API_KEY</label>
          {hasBrowserKey && (
            <button className="settings-link-button" type="button" onClick={removeBrowserKey}>Remove</button>
          )}
        </span>
        <div className="env-value">
          <span className="env-state">{browserKeyLabel(browserLlm.apiKey)}</span>
          <input
            id="settings-byok-key"
            className="env-input"
            type="password"
            autoComplete="off"
            data-agent-check="key"
            placeholder={hasBrowserKey ? 'paste to replace' : 'paste key (browser only)'}
            value={byokKeyInput}
            onChange={(event) => { setByokKeyInput(event.target.value); setByokError(''); setByokNote('') }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void applyBrowserKey()
              }
            }}
          />
          <button
            className="settings-link-button"
            type="button"
            data-agent-check="key-save"
            disabled={!byokKeyInput.trim() || byokBusy}
            onClick={() => void applyBrowserKey()}
          >
            {byokBusy ? 'Checking…' : 'Use in this browser'}
          </button>
        </div>
        {byokNote && <p className="env-hint">{byokNote}</p>}
        {byokError && <p className="settings-note settings-note-error" role="alert">{byokError}</p>}
        {!hasBrowserKey && browserLlm.mode === 'mine' && (
          <p className="env-hint">No browser key entered yet — chat stays on the free house service until you add one.</p>
        )}
        {hasBrowserKey && (
          <p className="env-hint">Held in memory and session storage for this tab only — cleared when you remove it, sign out, or close the tab.</p>
        )}
      </div>
    </>
  )

  return (
    <div className="settings-overlay">
      <button className="settings-backdrop" type="button" aria-label="Close settings" onClick={onClose} />
      <aside className="settings-panel" role="dialog" aria-modal="true" aria-label={signedIn ? 'Your Nadia settings' : 'Settings'}>
        <header className="settings-panel-header">
          <div>
            <h2 className="settings-title">{signedIn ? 'Your Nadia' : 'Settings'}</h2>
            <p className="settings-subtitle">
              {signedIn ? 'Everything here is yours alone.' : 'Your key stays in your browser — never sent to Nadia.'}
            </p>
          </div>
          <button className="settings-close" type="button" onClick={onClose} aria-label="Close settings">
            <X aria-hidden="true" />
          </button>
        </header>

        {!signedIn ? (
          <div className="settings-body">
            <div className="env-list">
              {browserKeySection}
              <div className="env-row">
                <span className="env-key">ACCOUNT</span>
                <p className="env-hint">Sign in with Google for your own MCP servers, memory, standing instructions, and voice &amp; face settings.</p>
                <div className="env-value">
                  <button className="settings-save" type="button" onClick={() => { onClose(); onSignIn?.() }}>Sign in with Google</button>
                </div>
              </div>
            </div>
          </div>
        ) : loadError ? (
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
              </div>
              <p className="env-hint">Kokoro Heart is free. Matilda runs on ElevenLabs.</p>
            </div>

            {browserKeySection}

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
