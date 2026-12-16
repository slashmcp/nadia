// Tool-name resolution for the chat route's dispatch layer.
//
// The registry keys tools by their EXPOSED name —
// `<serverSlug>__<toolName>` (glazyr__glazyr_navigate) — but the model
// does not reliably emit that form. The servers' own tool descriptions
// prime other shapes, and across Dec 15 three variants of the same
// tool were observed in the wild:
//
//   1. glazyr__glazyr_navigate — the exposed name (always worked)
//   2. glazyr_navigate         — the raw tool name (the b72ce46
//      raw-name fallback covered this one)
//   3. glazyr__navigate        — server slug + SHORT action name
//      (NOT covered — browse turns emitting this shape heard "not
//      available" while the endpoint sat healthy; that variance, not
//      registry or instance state, was the intermittent failure
//      window of Dec 15 evening)
//
// Resolution is therefore generalized: exact match first, then the
// raw-name fallback, then a slug-normalized match restricted to the
// named server. The ambiguity guard is absolute — more than one
// candidate is a guess, a guess is never dispatched, and the turn
// hears "not available" while the ambiguity is logged. Nothing here
// is specific to one server: the rules run off the registry's own
// slugs and tool names, so every connected server gets the same
// treatment.

export type ToolRegistryEntry = { serverSlug: string; toolName: string }

export type ToolResolution =
  | { kind: 'resolved'; exposed: string; entry: ToolRegistryEntry; rule: 'exact' | 'raw-name' | 'slug-normalized' }
  | { kind: 'ambiguous'; rule: 'raw-name' | 'slug-normalized'; candidates: string[] }
  | { kind: 'miss' }

export function resolveToolName(
  toolRegistry: Map<string, ToolRegistryEntry>,
  emitted: string,
): ToolResolution {
  const exact = toolRegistry.get(emitted)
  if (exact) return { kind: 'resolved', exposed: emitted, entry: exact, rule: 'exact' }

  const entries = [...toolRegistry.entries()]

  // (a) Raw-name fallback: a registered entry whose underlying
  // toolName is the emitted name, or whose exposed name ends with
  // `__<emitted>`.
  const rawMatches = entries.filter(
    ([exposed, entry]) => entry.toolName === emitted || exposed.endsWith(`__${emitted}`),
  )
  if (rawMatches.length === 1) {
    const [exposed, entry] = rawMatches[0]
    return { kind: 'resolved', exposed, entry, rule: 'raw-name' }
  }
  if (rawMatches.length > 1) {
    return { kind: 'ambiguous', rule: 'raw-name', candidates: rawMatches.map(([exposed]) => exposed) }
  }

  // (b) Slug-normalized match: parse the emitted name as
  // `<slug>__<rest>` (split on the first `__`) or, against the slugs
  // the registry actually carries, `<slug>_<rest>`. Candidates are
  // tools of THAT server whose toolName is the rest itself
  // (deepwiki_ask_question -> ask_question) or the slug-prefixed rest
  // (glazyr__navigate -> glazyr_navigate). Server slugs never contain
  // an underscore (house slugs are plain words; saved-server slugs
  // are dash-joined), so both parses are unambiguous to construct —
  // the candidate count is what decides.
  const parses: { slug: string; rest: string }[] = []
  const separator = emitted.indexOf('__')
  if (separator > 0) {
    parses.push({ slug: emitted.slice(0, separator), rest: emitted.slice(separator + 2) })
  }
  const knownSlugs = [...new Set(entries.map(([, entry]) => entry.serverSlug))]
    .sort((a, b) => b.length - a.length)
  for (const slug of knownSlugs) {
    if (emitted.startsWith(`${slug}_`) && !emitted.startsWith(`${slug}__`)) {
      const rest = emitted.slice(slug.length + 1)
      if (rest) parses.push({ slug, rest })
    }
  }
  const candidates = new Map<string, ToolRegistryEntry>()
  for (const { slug, rest } of parses) {
    if (!rest) continue
    for (const [exposed, entry] of entries) {
      if (entry.serverSlug !== slug) continue
      if (entry.toolName === rest || entry.toolName === `${slug}_${rest}`) {
        candidates.set(exposed, entry)
      }
    }
  }
  if (candidates.size === 1) {
    const [exposed, entry] = [...candidates.entries()][0]
    return { kind: 'resolved', exposed, entry, rule: 'slug-normalized' }
  }
  if (candidates.size > 1) {
    return { kind: 'ambiguous', rule: 'slug-normalized', candidates: [...candidates.keys()] }
  }

  return { kind: 'miss' }
}
