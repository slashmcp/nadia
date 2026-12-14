'use client'

import { useCallback, useEffect, useState } from 'react'
import { Check, KeyRound, Loader2, X } from 'lucide-react'
import type { McpServerEntry, PersonProfile } from '@/lib/person'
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
  if (!ref) return 'No key saved yet.'
  const suffix = ref.startsWith('set:') ? ref.slice(4) : ''
  return suffix ? `Key saved (…${suffix}).` : 'Key saved.'
}

export function SettingsPanel({ open, onClose }: SettingsPanelProps) {
  const [profile, setProfile] = useState<PersonProfile | null>(null)
  const [usage, setUsage] = useState<ProfileUsage | null>(null)
  const [loadError, setLoadError] = useState('')
  const [simliKeyInput, setSimliKeyInput] = useState('')
  const [otariKeyInput, setOtariKeyInput] = useState('')
  const [elevenlabsKeyInput, setElevenlabsKeyInput] = useState('')
  const [clearSimliKey, setClearSimliKey] = useState(false)
  const [clearOtariKey, setClearOtariKey] = useState(false)
  const [clearElevenlabsKey, setClearElevenlabsKey] = useState(false)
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
    setClearSimliKey(false)
    setClearOtariKey(false)
    setClearElevenlabsKey(false)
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
      setClearSimliKey(false)
      setClearOtariKey(false)
      setClearElevenlabsKey(false)
      setSaveState('saved')
    } catch (reason) {
      setSaveState('error')
      setSaveError(reason instanceof Error ? reason.message : 'Could not save your settings.')
    }
  }, [profile, saveState, simliKeyInput, otariKeyInput, elevenlabsKeyInput, clearSimliKey, clearOtariKey, clearElevenlabsKey, mcpServers])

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
            <section className="settings-section" aria-labelledby="settings-face-heading">
              <h3 id="settings-face-heading" className="settings-section-title">Character</h3>
              <div className="settings-options" role="radiogroup" aria-label="Character">
                {FACE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={profile.faceId === option.id}
                    className={`settings-option ${profile.faceId === option.id ? 'settings-option-selected' : ''}`}
                    onClick={() => update({ faceId: option.id })}
                  >
                    <span className="settings-option-name">{option.name}</span>
                    <span className="settings-option-desc">{option.description}</span>
                    {profile.faceId === option.id && <Check className="settings-option-check" aria-hidden="true" />}
                  </button>
                ))}
              </div>
            </section>

            <section className="settings-section" aria-labelledby="settings-voice-heading">
              <h3 id="settings-voice-heading" className="settings-section-title">Voice</h3>
              <div className="settings-options" role="radiogroup" aria-label="Voice">
                {VOICE_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={profile.voiceId === option.id}
                    className={`settings-option ${profile.voiceId === option.id ? 'settings-option-selected' : ''}`}
                    onClick={() => update({ voiceId: option.id })}
                  >
                    <span className="settings-option-name">{option.name}</span>
                    <span className="settings-option-desc">{option.description}</span>
                    {profile.voiceId === option.id && <Check className="settings-option-check" aria-hidden="true" />}
                  </button>
                ))}
                {!VOICE_OPTIONS.some((option) => option.id === profile.voiceId) && (
                  <div className="settings-option settings-option-selected" role="radio" aria-checked="true">
                    <span className="settings-option-name">Custom ElevenLabs voice</span>
                    <span className="settings-option-desc">{profile.voiceId}</span>
                    <Check className="settings-option-check" aria-hidden="true" />
                  </div>
                )}
              </div>
              {profile.elevenlabsKeyRef ? (
                <div className="settings-field">
                  <label className="settings-label" htmlFor="settings-custom-voice">Any voice on your ElevenLabs account</label>
                  <p className="settings-help">Your key is saved, so Nadia can speak in any voice on your ElevenLabs account — type its name or its voice ID and use it.</p>
                  <div className="settings-key-row">
                    <input
                      id="settings-custom-voice"
                      className="settings-input"
                      type="text"
                      autoComplete="off"
                      placeholder="Voice name or ID"
                      value={customVoiceInput}
                      onChange={(event) => setCustomVoiceInput(event.target.value)}
                    />
                    <button
                      className="settings-link-button"
                      type="button"
                      disabled={!customVoiceInput.trim()}
                      onClick={() => { update({ voiceId: customVoiceInput.trim() }); setCustomVoiceInput('') }}
                    >
                      Use this voice
                    </button>
                  </div>
                </div>
              ) : (
                <p className="settings-help">Kokoro Heart is free and already on. Add your ElevenLabs key under Your keys and you can use any voice on your ElevenLabs account.</p>
              )}
            </section>

            <section className="settings-section" aria-labelledby="settings-keys-heading">
              <h3 id="settings-keys-heading" className="settings-section-title">Your keys</h3>
              <div className="settings-field">
                <label className="settings-label" htmlFor="settings-simli-key">
                  <KeyRound aria-hidden="true" /> Your Simli key
                </label>
                <p className="settings-help">Your own Simli key means your face never waits on anyone else&rsquo;s. We&rsquo;ll know it works the first time your face starts. Don&rsquo;t have one? <a className="settings-key-link" href="https://app.simli.com" target="_blank" rel="noreferrer">Get it from your Simli dashboard</a> — it&rsquo;s under your profile&rsquo;s API key section.</p>
                <input
                  id="settings-simli-key"
                  className="settings-input"
                  type="password"
                  autoComplete="off"
                  placeholder={simliRef ? 'Saved — type to replace' : 'Paste your Simli key'}
                  value={simliKeyInput}
                  onChange={(event) => { setSimliKeyInput(event.target.value); setClearSimliKey(false); setSaveState('idle') }}
                />
                <div className="settings-key-row">
                  <span className="settings-key-state">{clearSimliKey ? 'Key will be removed on save.' : keyRefLabel(simliRef)}</span>
                  {profile.simliKeyRef && !clearSimliKey && (
                    <button className="settings-link-button" type="button" onClick={() => { setClearSimliKey(true); setSimliKeyInput(''); setSaveState('idle') }}>Remove</button>
                  )}
                </div>
                {simliRef && usage?.lastMintFailedAt && !clearSimliKey && (
                  <p className="settings-help">Last check failed — this key didn&rsquo;t start your face last time. If it has changed, paste the new one.</p>
                )}
              </div>
              <div className="settings-field">
                <label className="settings-label" htmlFor="settings-otari-key">
                  <KeyRound aria-hidden="true" /> Your Otari key
                </label>
                <p className="settings-help">After your free tier, Nadia runs on your Otari key. Don&rsquo;t have one? <a className="settings-key-link" href="https://otari.ai" target="_blank" rel="noreferrer">Create it at otari.ai</a> — sign in, open the API Keys tab, and click Generate.</p>
                <input
                  id="settings-otari-key"
                  className="settings-input"
                  type="password"
                  autoComplete="off"
                  placeholder={otariRef ? 'Saved — type to replace' : 'Paste your Otari key'}
                  value={otariKeyInput}
                  onChange={(event) => { setOtariKeyInput(event.target.value); setClearOtariKey(false); setSaveState('idle') }}
                />
                <div className="settings-key-row">
                  <span className="settings-key-state">{clearOtariKey ? 'Key will be removed on save.' : keyRefLabel(otariRef)}</span>
                  {profile.otariKeyRef && !clearOtariKey && (
                    <button className="settings-link-button" type="button" onClick={() => { setClearOtariKey(true); setOtariKeyInput(''); setSaveState('idle') }}>Remove</button>
                  )}
                </div>
                {usage && (
                  <p className="settings-help">
                    {otariRef && usage.houseRepliesLeft <= 0
                      ? 'Running on your Otari key.'
                      : <>Free tier: {usage.houseRepliesLeft} of {usage.freeTierLimit} house replies left this month.{otariRef ? ' Your Otari key is on file — it takes over when your free tier runs out.' : ''}</>}
                  </p>
                )}
              </div>
              <div className="settings-field">
                <label className="settings-label" htmlFor="settings-elevenlabs-key">
                  <KeyRound aria-hidden="true" /> Your ElevenLabs key
                </label>
                <p className="settings-help">Your own ElevenLabs key means Nadia speaks on your account, not the house one — your characters, your quota. Don&rsquo;t have one? <a className="settings-key-link" href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noreferrer">Get it from your ElevenLabs API keys page</a> — sign in and click Create API Key.</p>
                <input
                  id="settings-elevenlabs-key"
                  className="settings-input"
                  type="password"
                  autoComplete="off"
                  placeholder={elevenlabsRef ? 'Saved — type to replace' : 'Paste your ElevenLabs key'}
                  value={elevenlabsKeyInput}
                  onChange={(event) => { setElevenlabsKeyInput(event.target.value); setClearElevenlabsKey(false); setSaveState('idle') }}
                />
                <div className="settings-key-row">
                  <span className="settings-key-state">{clearElevenlabsKey ? 'Key will be removed on save.' : keyRefLabel(elevenlabsRef)}</span>
                  {profile.elevenlabsKeyRef && !clearElevenlabsKey && (
                    <button className="settings-link-button" type="button" onClick={() => { setClearElevenlabsKey(true); setElevenlabsKeyInput(''); setSaveState('idle') }}>Remove</button>
                  )}
                </div>
              </div>
              <p className="settings-help">Your key is stored encrypted on the server and never shown again — only its last 4 digits are displayed here.</p>
              <p className="settings-help">Keys saved before today kept only a masked note — paste your key once more and it&rsquo;s stored securely this time.</p>
            </section>

            <section className="settings-section" aria-labelledby="settings-mcp-heading">
              <h3 id="settings-mcp-heading" className="settings-section-title">MCP servers</h3>
              <p className="settings-help">Your MCP servers, saved to your Nadia. She can list these and call them from chat. Remote servers only (https) — servers that need a sign-in key don&rsquo;t work yet in this version.</p>
              {mcpServers.length === 0 ? (
                <p className="settings-note">No MCP servers saved yet.</p>
              ) : (
                <ul className="settings-mcp-list">
                  {mcpServers.map((server) => (
                    <li key={server.url} className="settings-mcp-item">
                      <span className="settings-mcp-text">
                        <span className="settings-mcp-name">{server.name}</span>
                        <span className="settings-mcp-url">{server.url}</span>
                      </span>
                      <button className="settings-link-button" type="button" onClick={() => { setMcpServers((current) => current.filter((item) => item.url !== server.url)); setSaveState('idle') }}>Remove</button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="settings-field">
                <label className="settings-label" htmlFor="settings-mcp-name">Server name</label>
                <input
                  id="settings-mcp-name"
                  className="settings-input"
                  type="text"
                  autoComplete="off"
                  maxLength={40}
                  placeholder="e.g. GitHub"
                  value={mcpName}
                  onChange={(event) => setMcpName(event.target.value)}
                />
              </div>
              <div className="settings-field">
                <label className="settings-label" htmlFor="settings-mcp-url">Server URL</label>
                <input
                  id="settings-mcp-url"
                  className="settings-input"
                  type="url"
                  autoComplete="off"
                  placeholder="https://…"
                  value={mcpUrl}
                  onChange={(event) => setMcpUrl(event.target.value)}
                />
              </div>
              <button className="settings-link-button" type="button" disabled={!mcpName.trim() || !mcpUrl.trim() || mcpServers.length >= 16} onClick={addMcpServer}>Add server</button>
            </section>

            <section className="settings-section" aria-labelledby="settings-memory-heading">
              <h3 id="settings-memory-heading" className="settings-section-title">Memory</h3>
              <p className="settings-help">What Nadia remembers about you, in your own file. She only adds what you approve in chat — and anything written here is hers to use, so a line you delete is gone for good.</p>
              <label className="sr-only" htmlFor="settings-memory">Your memory</label>
              <textarea
                id="settings-memory"
                className="settings-textarea"
                rows={5}
                maxLength={8000}
                placeholder="Nothing remembered yet."
                value={memoryMd}
                onChange={(event) => { setMemoryMd(event.target.value); setSaveState('idle') }}
              />
            </section>

            <section className="settings-section" aria-labelledby="settings-charter-heading">
              <h3 id="settings-charter-heading" className="settings-section-title">Charter additions</h3>
              <p className="settings-help">Your own instructions, layered on Nadia&rsquo;s charter. They can extend it — never weaken its fences.</p>
              <label className="sr-only" htmlFor="settings-charter">Your charter additions</label>
              <textarea
                id="settings-charter"
                className="settings-textarea"
                rows={5}
                maxLength={4000}
                placeholder="e.g. Always greet me with the day&rsquo;s first task."
                value={profile.charterAdditions}
                onChange={(event) => update({ charterAdditions: event.target.value })}
              />
            </section>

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
