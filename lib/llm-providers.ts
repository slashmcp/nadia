/**
 * Browser-direct LLM providers a visitor can bring their own key for.
 * Client-safe (zero Node imports): visitor keys live strictly in the
 * browser (memory + sessionStorage) and requests go straight from the
 * browser to the provider or router endpoint chosen here — never to
 * Nadia's server or core.seller.glazyr.com.
 */
export type BrowserLlmProviderId = 'otari' | 'openai' | 'anthropic' | 'gemini' | 'custom'

export interface BrowserLlmPreset {
  id: Exclude<BrowserLlmProviderId, 'custom'>
  label: string
  baseUrl: string
  model: string
  temperature?: number
  tokenLimitField: 'max_tokens' | 'max_completion_tokens'
  reasoningEffort?: string
  browserHeaders?: Record<string, string>
  keyUrl: string
  /** Optional model-list endpoint check before test-chat validation. */
  modelsUrl?: string
  modelsHeaders?: (apiKey: string) => Record<string, string>
}

export const BROWSER_LLM_PRESETS: BrowserLlmPreset[] = [
  {
    id: 'otari',
    label: 'Otari',
    baseUrl: 'https://api.otari.ai/api/v1',
    model: 'google/gemini-2.5-flash',
    temperature: 0.65,
    tokenLimitField: 'max_tokens',
    keyUrl: 'https://otari.ai',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.1-terra',
    tokenLimitField: 'max_completion_tokens',
    reasoningEffort: 'none',
    keyUrl: 'https://platform.openai.com/api-keys',
    modelsUrl: 'https://api.openai.com/v1/models',
    modelsHeaders: (apiKey) => ({ authorization: `Bearer ${apiKey}` }),
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-5',
    temperature: 0.65,
    tokenLimitField: 'max_tokens',
    browserHeaders: { 'anthropic-dangerous-direct-browser-access': 'true' },
    keyUrl: 'https://console.anthropic.com/settings/keys',
    modelsUrl: 'https://api.anthropic.com/v1/models',
    modelsHeaders: (apiKey) => ({
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    }),
  },
  {
    id: 'gemini',
    label: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-3.5-flash-lite',
    temperature: 0.65,
    tokenLimitField: 'max_tokens',
    keyUrl: 'https://aistudio.google.com/apikey',
    modelsUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/models',
    modelsHeaders: (apiKey) => ({ authorization: `Bearer ${apiKey}` }),
  },
]

export function getLlmPreset(id: Exclude<BrowserLlmProviderId, 'custom'>): BrowserLlmPreset {
  return BROWSER_LLM_PRESETS.find((preset) => preset.id === id) as BrowserLlmPreset
}

export interface BrowserLlmTargetConfig {
  provider: BrowserLlmProviderId
  apiKey: string
  customBaseUrl?: string
  customModel?: string
}

export interface ResolvedBrowserLlmTarget {
  label: string
  baseUrl: string
  endpoint: string
  model: string
  temperature?: number
  tokenLimitField: 'max_tokens' | 'max_completion_tokens'
  reasoningEffort?: string
  headers: Record<string, string>
}

export function resolveBrowserLlmTarget(config: BrowserLlmTargetConfig): ResolvedBrowserLlmTarget {
  const apiKey = config.apiKey.trim()
  if (config.provider === 'custom') {
    const rawBase = (config.customBaseUrl ?? '').trim().replace(/\/+$/, '')
    const baseUrl = rawBase.endsWith('/chat/completions')
      ? rawBase.slice(0, -'/chat/completions'.length)
      : rawBase
    const model = (config.customModel ?? '').trim()
    return {
      label: 'Custom router',
      baseUrl,
      endpoint: `${baseUrl}/chat/completions`,
      model,
      temperature: 0.65,
      tokenLimitField: 'max_tokens',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
    }
  }
  const preset = getLlmPreset(config.provider)
  const baseUrl = preset.baseUrl.replace(/\/+$/, '')
  return {
    label: preset.label,
    baseUrl,
    endpoint: `${baseUrl}/chat/completions`,
    model: preset.model,
    temperature: preset.temperature,
    tokenLimitField: preset.tokenLimitField,
    reasoningEffort: preset.reasoningEffort,
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      ...(preset.browserHeaders ?? {}),
    },
  }
}
