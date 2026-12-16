'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, Loader2, X } from 'lucide-react'
import type { McpServerEntry, PersonProfile } from '@/lib/person'
import { MCP_PICKS } from '@/lib/mcp-picks'
import { FACE_OPTIONS, VOICE_OPTIONS } from '@/lib/profile-options'

type SaveState = 'idle' | 'saving' | 'saved' | 'error'

interface SettingsPanelProps {
  open: boolean
  onClose: () => void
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
  const [mcpServers, setMcpServers] = useState<McpServerEntry[]>([])
  const [memoryMd, setMemoryMd] = useState('')
  const [mcpName, setMcpName] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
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
    const patch: Record<string, unknown> = {
      faceId: profile.faceId,
      voiceId: profile.voiceId,
      brainPreference: profile.brainPreference,
      charterAdditions: profile.charterAdditions,
      memoryMd,
      mcpServers,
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
  }, [profile, saveState, simliKeyInput, otariKeyInput, elevenlabsKeyInput, openaiKeyInput, geminiKeyInput, anthropicKeyInput, clearSimliKey, clearOtariKey, clearElevenlabsKey, clearOpenaiKey, clearGeminiKey, clearAnthropicKey, mcpServers])

  const addMcpServer = useCallback(() => {
    const name = mcpName.trim()
    const url = mcpUrl.trim()
    if (!name || !url || mcpServers.length >= 16) return
    if (mcpServers.some((server) => server.url === url)) { setMcpName(''); setMcpUrl(''); return }
    setMcpServers((current) => [...current, { name, url, addedAt: new Date().toISOString() }])
    setMcpName('')
    setMcpUrl('')
    setSaveState('idle')
  }, [mcpName, mcpUrl, mcpServers])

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
                {mcpServers.length === 0 ? (
                  <span className="env-state">none</span>
                ) : (
                  <ul className="env-mcp-list">
                    {mcpServers.map((server) => (
                      <li key={server.url} className="env-mcp-item">
                        <span className="env-mono">{server.name} = {server.url}</span>
                        <button className="settings-link-button" type="button" onClick={() => { setMcpServers((current) => current.filter((item) => item.url !== server.url)); setSaveState('idle') }}>Remove</button>
                      </li>
                    ))}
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
                            onClick={() => { setMcpName(pick.name); setMcpUrl(pick.url ?? ''); setSaveState('idle') }}
                          >
                            <span className="env-mono">{pick.name}</span>
                            <span className="env-mcp-pick-desc">{pick.description}</span>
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
                  <p className="env-hint">Most hosted picks ask you to sign in when they connect — that sign-in is not wired up yet. DeepWiki works right away.</p>
                </div>
              </div>
              <p className="env-hint">Remote https servers she can call from chat.</p>
            </div>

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
