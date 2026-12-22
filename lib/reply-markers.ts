import { FACE_IDS, FACE_OPTIONS, VOICE_IDS, VOICE_OPTIONS } from '@/lib/profile-options'

export type ReplyChoice = { label: string; message?: string; url?: string; action?: 'signin' | 'mcp-proof' | 'x402-proof' }

export type SettingKeyKind = 'llm' | 'otari' | 'openai' | 'gemini' | 'anthropic' | 'custom'

export type SettingProposal =
  | { kind: 'voice'; label: string; voiceId: string }
  | { kind: 'face'; label: string; faceId: string }
  | { kind: 'mcpServer'; label: string; name: string; url: string }
  | { kind: 'charter'; label: string; text: string }
  | { kind: 'goals'; label: string; text: string }
  | { kind: 'key'; label: string; keyKind: SettingKeyKind }

const CHOICES_PATTERN = /\n?\[CHOICES:\s*([^\]\n]{1,300})\]\s*$/
const MEMORY_PROPOSAL_PATTERN = /\n?\[REMEMBER:\s*([^\]\n]{1,500})\]\s*$/
const SETTING_PROPOSAL_PATTERN = /\n?\[SETTING:\s*([^\]\n]{1,600})\]\s*$/

export function extractChoices(reply: string): { reply: string; choices: ReplyChoice[] } {
  const match = reply.match(CHOICES_PATTERN)
  if (!match) return { reply, choices: [] }
  const choices: ReplyChoice[] = []
  for (const part of match[1].split('|')) {
    const entry = part.trim()
    if (!entry) continue
    const link = entry.match(/^(.{1,40}?)\s*->\s*(https:\/\/[^\s]+)$/)
    if (link) choices.push({ label: link[1].trim(), url: link[2] })
    else if (entry.length <= 40) choices.push({ label: entry, message: entry })
    if (choices.length >= 4) break
  }
  const visible = reply.slice(0, match.index).trim()
  return { reply: visible || 'Here are your options.', choices }
}

export function extractMemoryProposal(reply: string): { reply: string; proposal: string | null } {
  const match = reply.match(MEMORY_PROPOSAL_PATTERN)
  if (!match) return { reply, proposal: null }
  const proposal = match[1].trim()
  const visible = reply.slice(0, match.index).trim()
  return { reply: visible || 'I’d like to remember that — the note is below.', proposal: proposal || null }
}

export function extractSettingProposal(reply: string): { reply: string; setting: SettingProposal | null } {
  const match = reply.match(SETTING_PROPOSAL_PATTERN)
  if (!match) return { reply, setting: null }
  const visible = reply.slice(0, match.index).trim()
  const shown = visible || 'The card below has it.'
  const body = match[1].trim()
  const eq = body.indexOf('=')
  if (eq < 0) return { reply: shown, setting: null }
  const field = body.slice(0, eq).trim()
  const value = body.slice(eq + 1).trim()
  if (field === 'voiceId' && VOICE_IDS.includes(value)) {
    const name = VOICE_OPTIONS.find((option) => option.id === value)?.name ?? value
    return { reply: shown, setting: { kind: 'voice', label: `Voice — ${name}`, voiceId: value } }
  }
  if (field === 'faceId' && FACE_IDS.includes(value)) {
    const name = FACE_OPTIONS.find((option) => option.id === value)?.name ?? value
    return { reply: shown, setting: { kind: 'face', label: `Character — ${name}`, faceId: value } }
  }
  if (
    field === 'key' &&
    (value === 'llm' || value === 'otari' || value === 'openai' || value === 'gemini' || value === 'anthropic' || value === 'custom')
  ) {
    const label = value === 'otari' ? 'Your Otari key'
      : value === 'openai' ? 'Your OpenAI key'
      : value === 'gemini' ? 'Your Gemini key'
      : value === 'anthropic' ? 'Your Anthropic key'
      : value === 'custom' ? 'Your custom router key'
      : 'Your LLM key'
    return { reply: shown, setting: { kind: 'key', label, keyKind: value } }
  }
  if (field === 'mcpServer') {
    const parts = value.split('|').map((part) => part.trim())
    if (parts.length === 2 && parts[0] && parts[0].length <= 40 && parts[1]) {
      try {
        const url = new URL(parts[1])
        const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
        if (url.protocol === 'https:' || (url.protocol === 'http:' && isLocal)) {
          return { reply: shown, setting: { kind: 'mcpServer', label: `MCP server — ${parts[0]}`, name: parts[0], url: url.toString() } }
        }
      } catch { /* not a URL — dropped below */ }
    }
    return { reply: shown, setting: null }
  }
  if (field === 'charterAdditions' && value && value.length <= 1000) {
    return { reply: shown, setting: { kind: 'charter', label: 'Standing instructions', text: value } }
  }
  if (field === 'goals' && value && value.length <= 500) {
    return { reply: shown, setting: { kind: 'goals', label: 'Your goals', text: value } }
  }
  return { reply: shown, setting: null }
}
