import { createHash } from 'node:crypto'

/**
 * Per-person profile: everything that makes Nadia *theirs* — their chosen
 * face and voice, their own Simli key (one live face session per key), their
 * MCP tools, and their charter additions. Storage lands per person under the
 * key derived from their sign-in email; profiles never mix across people.
 */
/**
 * One MCP server a person has saved in Settings (remote HTTP servers
 * only). A server that authenticates with a static token (GitHub and
 * its kind) carries only the token's masked ref here — the token
 * itself lives encrypted in the secrets store (lib/secrets.ts),
 * keyed by the server's URL, and never enters the profile.
 */
export interface McpServerEntry {
  name: string
  url: string
  addedAt: string
  /** Masked ref to this server's token in the secrets store (`set:<last4>`), or null when the server has no token. Never the token itself. */
  tokenRef: string | null
  /** Masked ref to this server's OAuth connection in the secrets store (`set:<last4>` of its refresh token), or null when the server is not connected by sign-in. The tokens themselves never enter the profile. */
  oauthRef: string | null
  /** Display label for the account the OAuth sign-in connected (an email or name the provider returned), or null when it returned none. Display only. */
  oauthAccount: string | null
  /** True when the sign-in's refresh has failed and the connection is dead until the person reconnects it in Settings. Recomputed against the secrets store on every profile read. */
  oauthNeedsReconnect: boolean
}

export interface PersonProfile {
  /** Simli face ID for the character this person chose. */
  faceId: string
  /** ElevenLabs voice ID this person chose. */
  voiceId: string
  /** Reference to the person's own Simli API key in the secrets store — never the key itself. */
  simliKeyRef: string | null
  /** Reference to the person's own Otari (LLM) API key — required once their generous free tier runs out. Never the key itself. */
  otariKeyRef: string | null
  /** Reference to the person's own ElevenLabs API key — when present, Nadia speaks on their account instead of the house key. Never the key itself. */
  elevenlabsKeyRef: string | null
  /** Reference to the person's own OpenAI API key — when present, Nadia's chat runs on it. Never the key itself. */
  openaiKeyRef: string | null
  /** Reference to the person's own Gemini (Google AI) API key — when present, Nadia's chat runs on it. Never the key itself. */
  geminiKeyRef: string | null
  /** Reference to the person's own Anthropic API key — when present, Nadia's chat runs on it. Never the key itself. */
  anthropicKeyRef: string | null
  /**
   * Whose brain runs this person's chat (Will's ruling, Dec 15):
   * 'house' — the free house service is the default for everyone;
   * 'mine' — the person opted in to running on their own LLM key
   * (with the house service as the fallback when their key fails).
   * Keys on file are never used for chat unless this says 'mine'.
   */
  brainPreference: 'house' | 'mine'
  /** Names of the MCP tools this person has connected. */
  mcpTools: string[]
  /** MCP servers this person has saved in Settings. */
  mcpServers: McpServerEntry[]
  /** This person's own charter additions, layered under the charter's fences. */
  charterAdditions: string
  /** What this person wants to achieve — asked early in the onboarding interview; her setup suggestions are ordered by it. */
  goals: string
  /** Whether live captions are shown on stage (default true). Saved per signed-in person when toggled. */
  captionsOn: boolean
}

export const DEFAULT_PROFILE: PersonProfile = {
  faceId: '14c60d62-6ebf-424d-b626-1f4f91c33b04', // Anna
  voiceId: 'kokoro:af_heart', // Kokoro Heart — the free default (runs locally, no key, no per-call cost). ElevenLabs voices are opt-in; a custom one needs the person's own ElevenLabs key.
  simliKeyRef: null,
  otariKeyRef: null,
  elevenlabsKeyRef: null,
  openaiKeyRef: null,
  geminiKeyRef: null,
  anthropicKeyRef: null,
  brainPreference: 'house',
  mcpTools: [],
  mcpServers: [],
  charterAdditions: '',
  goals: '',
  captionsOn: true,
}

/** Stable storage key for a person, derived from their sign-in email. */
export function personKeyFromEmail(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32)
}
