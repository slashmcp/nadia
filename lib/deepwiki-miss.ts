// DeepWiki-miss → GitHub redirect (Dec 16).
//
// Convicted mechanism: DeepWiki only answers for repositories in its
// public index. For any other repository its tools return an MCP
// error — "Error processing question: Repository not found. Visit
// https://deepwiki.com to index it. Requested repos: <owner/repo>"
// (verified live against mcp.deepwiki.com, Dec 16) — which
// lib/mcp.ts's callTool turns into a thrown error, so in the chat
// route the miss usually surfaces through the generic tool-failure
// path, not as a normal result. TOOLS_INSTRUCTIONS already told the
// model to prefer a connected GitHub server for repository questions,
// and the model ignored it: asked about slashmcp/Nadia with GitHub
// connected and answering 200 in the same request, it reported
// DeepWiki's miss as the final answer (Dec 15). A prompt alone does
// not hold this line, so the route also intercepts the miss
// deterministically — when a DeepWiki result is a repository miss AND
// a GitHub server is connected in the same registry, the tool result
// the model sees next carries an explicit directive to answer through
// the GitHub server's tools before replying. When GitHub is not
// connected, nothing here fires and the standing honest explanation
// (not in the public index + the Settings pointer) stands.

/** The slice of the chat route's tool registry this module needs. */
export interface RegistryShape {
  clients: Map<string, unknown>
  configs: Map<string, { url: string }>
  toolRegistry: Map<string, { serverSlug: string; toolName: string }>
}

// Keyed on what DeepWiki really returns (probed live, above): its
// miss results are short error strings carrying "Repository not
// found". The looser shapes cover the same miss reported in words.
const MISS_PATTERNS: RegExp[] = [
  /repository not found/i,
  /repo(?:sitory)?\b[^.]{0,60}\bnot (?:been )?indexed/i,
  /not in (?:the |its |deepwiki'?s )?index/i,
]

// A genuine wiki answer can mention a missing repository in passing;
// DeepWiki's own miss results are short. The length cap keeps the
// interceptor off real content.
const MISS_MAX_LENGTH = 1000

export function isDeepWikiMiss(text: string): boolean {
  if (!text || text.length > MISS_MAX_LENGTH) return false
  return MISS_PATTERNS.some((pattern) => pattern.test(text))
}

/**
 * The slug of the connected GitHub server in this registry, or null.
 * Identified by the GitHub MCP endpoint in the server's URL, or by
 * the slug a saved server named "GitHub" derives to — a server only
 * counts when it actually connected (it is in `clients`).
 */
export function findGitHubServerSlug(registry: RegistryShape): string | null {
  for (const slug of registry.clients.keys()) {
    if (slug === 'github') return slug
    const url = registry.configs.get(slug)?.url ?? ''
    if (url.includes('api.githubcopilot.com')) return slug
  }
  return null}

/**
 * The redirect for one dispatched tool call, or null when the call is
 * not a DeepWiki repository miss with GitHub connected. `resultText`
 * is what the call produced: the result text on the success path, or
 * the thrown error's message on the failure path (where a DeepWiki
 * miss normally arrives).
 */
export function deepWikiMissRedirect(input: {
  serverSlug: string
  resultText: string
  repoName?: string
  registry: RegistryShape
}): { directive: string; githubSlug: string } | null {
  if (input.serverSlug !== 'deepwiki') return null
  if (!isDeepWikiMiss(input.resultText)) return null
  const githubSlug = findGitHubServerSlug(input.registry)
  if (!githubSlug) return null
  const examples = [...input.registry.toolRegistry.entries()]
    .filter(([, entry]) => entry.serverSlug === githubSlug)
    .map(([exposed]) => exposed)
    .slice(0, 4)
  const repo = input.repoName ? `the repository \`${input.repoName}\`` : 'this repository'
  const directive = [
    `DeepWiki has no index entry for ${repo} — that miss settles nothing, because the visitor's GitHub server is connected in this chat.`,
    `Before you reply, answer the visitor's question using the GitHub server's tools${examples.length ? ` (for example ${examples.join(', ')})` : ''}: read the repository itself — its files, README, and structure.`,
    'Do not present DeepWiki\'s miss as your answer, and do not tell the visitor the repository could not be found when GitHub can read it.',
  ].join(' ')
  return { directive, githubSlug }
}
