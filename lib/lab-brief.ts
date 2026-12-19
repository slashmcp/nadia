import { readFileSync } from 'node:fs'
import path from 'node:path'

let cached: string | null = null

/**
 * Nadia's standing Glazyr lab brief, loaded verbatim from
 * nadia-lab-brief.md at the repo root and cached for the process.
 * Server-side standing knowledge (additive; not per-user memory).
 */
export function getLabBrief(): string {
  if (cached) return cached
  cached = readFileSync(path.join(process.cwd(), 'nadia-lab-brief.md'), 'utf8').trim()
  return cached
}
