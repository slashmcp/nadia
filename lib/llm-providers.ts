/**
 * LLM providers a person can bring their own key for — the single
 * source of truth for the personal-brain table. The chat route
 * (app/api/chat/route.ts) resolves personal keys through it, and the
 * profile route (app/api/profile/route.ts) validates a freshly pasted
 * key against the exact model named here, so a pairing that would fail
 * at chat time fails at save time instead.
 *
 * Each provider exposes an OpenAI-compatible chat endpoint, so the
 * chat route speaks the same protocol to all of them; only the base
 * URL, model, key — and the request shape below — change. Precedence
 * is the array order: OpenAI, then Anthropic, then Gemini.
 *
 * Request shape is per provider because the providers do not accept
 * the same parameters:
 * - OpenAI shut gpt-5-mini down on Dec 11, 2026 (calls now 404 with
 *   code model_not_found — "The model `gpt-5-mini` has been
 *   deprecated"); its deprecations page names gpt-6.1-terra as the
 *   replacement, so the OpenAI entry names terra. The GPT-5/6
 *   reasoning families reject a non-default `temperature` and reject
 *   `max_tokens` in favour of `max_completion_tokens`, so the entry
 *   omits temperature and uses the completion-tokens field; it also
 *   pins reasoning_effort to 'none' so a short chat reply is not
 *   spent on reasoning tokens, and — per terra's model page, "Tool
 *   calling requires the Responses API" — it cannot take tool calls
 *   on Chat Completions, so the chat route sends it none (the house
 *   brain keeps the tools; porting this leg to the Responses API is
 *   the follow-up if tools on a personal OpenAI key are ever wanted).
 * - The Gemini entry names gemini-3.5-flash-lite: Google retired
 *   gemini-2.5-flash for new-user keys (a chat call 404s with "no
 *   longer available to new users… use models/gemini-3.5-flash-lite"),
 *   which is the failure that made every signed-in turn on a personal
 *   Gemini key die while anonymous chat — the house path — kept
 *   working. (Verified live against a real new-user key, Dec 15.)
 */
export interface PersonalLlmProvider {
  kind: 'openai' | 'anthropic' | 'gemini'
  label: string
  baseUrl: string
  model: string
  /** Sampling temperature for the chat call; undefined omits the field entirely. */
  temperature?: number
  /** Which token-limit field this provider's chat endpoint accepts. */
  tokenLimitField: 'max_tokens' | 'max_completion_tokens'
  /** Reasoning effort for reasoning models; undefined omits the field. */
  reasoningEffort?: string
  /** Whether this model accepts tool calls on Chat Completions at all. */
  chatCompletionsTools: boolean
}

export const PERSONAL_LLM_PROVIDERS: PersonalLlmProvider[] = [
  { kind: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.1-terra', tokenLimitField: 'max_completion_tokens', reasoningEffort: 'none', chatCompletionsTools: false },
  { kind: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5', temperature: 0.65, tokenLimitField: 'max_tokens', chatCompletionsTools: true },
  { kind: 'gemini', label: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash-lite', temperature: 0.65, tokenLimitField: 'max_tokens', chatCompletionsTools: true },
]

export function personalProvider(kind: 'openai' | 'anthropic' | 'gemini'): PersonalLlmProvider {
  return PERSONAL_LLM_PROVIDERS.find((provider) => provider.kind === kind) as PersonalLlmProvider
}
