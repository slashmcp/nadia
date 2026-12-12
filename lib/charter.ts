import { readFileSync } from 'node:fs'
import path from 'node:path'

let cached: string | null = null

/**
 * Nadia's system prompt is built from CHARTER.md at the repo root — the
 * single source of truth for her persona and fences. Throws if the charter
 * cannot be loaded: she does not chat without it.
 */
export function getCharter(): string {
  if (cached) return cached
  cached = readFileSync(path.join(process.cwd(), 'CHARTER.md'), 'utf8').trim()
  return cached
}
