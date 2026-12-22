export type ChartType = 'bar' | 'line'

export interface ChartSpec {
  type: ChartType
  title: string
  labels: string[]
  values: number[]
  unit?: string
  source?: string
}

const CHART_MARKER = '[CHART:'
const STREAM_MARKERS = ['[CHART:', '[CHOICES:', '[REMEMBER:', '[SETTING:', '[HOUSE_TOOLS]'] as const
const NUMBER_PATTERN = /(?<![A-Za-z0-9_])-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?<![A-Za-z0-9_])-?\d+(?:\.\d+)?/g
const WEATHER_METRIC_CUE = /celsius|°c|km\/h|kph/i

/**
 * Validate a candidate chart spec strictly. Only bar and line charts
 * with 2..12 short labels and matching finite numeric values survive.
 */
export function parseChartSpec(raw: unknown): ChartSpec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const candidate = raw as Record<string, unknown>
  if (candidate.type !== 'bar' && candidate.type !== 'line') return null
  if (typeof candidate.title !== 'string') return null
  const title = candidate.title.trim()
  if (!title || title.length > 120) return null

  if (!Array.isArray(candidate.labels) || !Array.isArray(candidate.values)) return null
  if (candidate.labels.length < 2 || candidate.labels.length > 12) return null
  if (candidate.values.length !== candidate.labels.length) return null

  const labels: string[] = []
  for (const item of candidate.labels) {
    if (typeof item !== 'string') return null
    const label = item.trim()
    if (!label || label.length > 40) return null
    labels.push(label)
  }

  const values: number[] = []
  for (const item of candidate.values) {
    if (typeof item !== 'number' || !Number.isFinite(item)) return null
    values.push(item)
  }

  const spec: ChartSpec = { type: candidate.type, title, labels, values }

  if (typeof candidate.unit === 'string') {
    const unit = candidate.unit.trim()
    if (unit.length >= 1 && unit.length <= 24) spec.unit = unit
  }
  if (typeof candidate.source === 'string') {
    const source = candidate.source.trim()
    if (source.length >= 1 && source.length <= 80) spec.source = source
  }

  return spec
}

/**
 * Locate the end index (exclusive) of a `[CHART: {...}]` tag starting
 * at `start`, tracking brace depth while respecting JSON strings and
 * backslash escapes because labels/values arrays contain `[` and `]`.
 */
function findChartTagBounds(text: string, start: number): { jsonText: string | null; end: number } {
  const afterMarker = start + CHART_MARKER.length
  const braceStart = text.indexOf('{', afterMarker)
  if (braceStart === -1) {
    const closeBracket = text.indexOf(']', afterMarker)
    return { jsonText: null, end: closeBracket === -1 ? text.length : closeBracket + 1 }
  }

  // Ensure nothing unexpected precedes the opening brace besides whitespace.
  if (text.slice(afterMarker, braceStart).trim().length > 0) {
    const closeBracket = text.indexOf(']', afterMarker)
    return { jsonText: null, end: closeBracket === -1 ? text.length : closeBracket + 1 }
  }

  let depth = 0
  let inString = false
  let escaped = false
  let braceEnd = -1

  for (let i = braceStart; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        braceEnd = i
        break
      }
    }
  }

  if (braceEnd === -1) {
    // Truncated JSON object — strip to the end so raw JSON never leaks.
    return { jsonText: null, end: text.length }
  }

  const jsonText = text.slice(braceStart, braceEnd + 1)
  let end = braceEnd + 1
  while (end < text.length && /\s/.test(text[end])) end += 1
  if (end < text.length && text[end] === ']') {
    end += 1
  } else {
    // Missing closing bracket: still strip the JSON payload cleanly.
    return { jsonText: null, end: braceEnd + 1 }
  }

  return { jsonText, end }
}

/**
 * Strip `[CHART: {...}]` from a model reply and return the validated
 * ChartSpec (or null if absent/malformed). Preserves surrounding text
 * and any other trailing markers like `[CHOICES: ...]`.
 */
export function extractChartSpec(reply: string): { reply: string; chart: ChartSpec | null } {
  let cursor = reply.indexOf(CHART_MARKER)
  if (cursor === -1) return { reply, chart: null }

  let chart: ChartSpec | null = null
  let cleaned = reply

  // Walk all occurrences (normally at most one) so stray/malformed tags
  // never leak into visible captions or spoken audio.
  while (cursor !== -1) {
    const { jsonText, end } = findChartTagBounds(cleaned, cursor)
    if (chart === null && jsonText !== null) {
      try {
        chart = parseChartSpec(JSON.parse(jsonText))
      } catch {
        chart = null
      }
    }
    const cutStart = cursor > 0 && cleaned[cursor - 1] === '\n' ? cursor - 1 : cursor
    const before = cleaned.slice(0, cutStart)
    const after = cleaned.slice(end)
    cleaned = `${before}${after}`
    cursor = cleaned.indexOf(CHART_MARKER)
  }

  const normalized = cleaned.replace(/\n{3,}/g, '\n\n').trim()
  return { reply: normalized, chart }
}

function collectNumbersFromText(text: string, into: number[], includeWeatherConversions: boolean): void {
  const matches = text.match(NUMBER_PATTERN)
  if (!matches) return
  const allowWeather = includeWeatherConversions && WEATHER_METRIC_CUE.test(text)
  for (const raw of matches) {
    const numeric = Number(raw.replace(/,/g, ''))
    if (!Number.isFinite(numeric)) continue
    into.push(numeric)
    if (allowWeather) {
      into.push(Math.round((numeric * 9) / 5 + 32))
      into.push(Number(((numeric * 9) / 5 + 32).toFixed(1)))
      into.push(Math.round(numeric * 0.621371))
    }
  }
}

/**
 * Deterministic grounding fence: every numeric value in `spec.values`
 * must match a number actually present in the context/tool sources
 * within `1e-9`. A fabricated number drops the entire chart.
 */
export function isChartGrounded(
  spec: ChartSpec,
  sources: { contextTexts: string[]; toolTexts?: string[] },
): boolean {
  const available: number[] = []
  for (const text of sources.contextTexts) {
    if (text) collectNumbersFromText(text, available, false)
  }
  for (const text of sources.toolTexts ?? []) {
    if (text) collectNumbersFromText(text, available, true)
  }
  if (!available.length) return false

  return spec.values.every((value) =>
    Number.isFinite(value) && available.some((candidate) => Math.abs(candidate - value) <= 1e-9),
  )
}

/**
 * Exact, phone-legible value formatting (never abbreviates 52790 -> 53k).
 */
export function formatChartValue(value: number, unit?: string): string {
  const formatted = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 }).format(value)
  if (unit === '$' || unit === 'USD') return `$${formatted}`
  return formatted
}

/**
 * How much of the round's streamed text is safe to emit to the client.
 * Holds back starting at the earliest control marker (`[CHART:`,
 * `[CHOICES:`, `[REMEMBER:`, `[SETTING:`) — even when another marker
 * follows it — or at a trailing partial prefix of any marker.
 */
export function safeEmitLength(text: string): number {
  let earliest = -1
  for (const marker of STREAM_MARKERS) {
    const index = text.indexOf(marker)
    if (index !== -1 && (earliest === -1 || index < earliest)) {
      earliest = index
    }
  }
  if (earliest !== -1) {
    return earliest > 0 && text[earliest - 1] === '\n' ? earliest - 1 : earliest
  }

  const tailStart = text.lastIndexOf('[')
  if (tailStart >= 0) {
    const tail = text.slice(tailStart)
    if (STREAM_MARKERS.some((marker) => marker.startsWith(tail))) {
      return tailStart > 0 && text[tailStart - 1] === '\n' ? tailStart - 1 : tailStart
    }
  }

  return text.length
}
