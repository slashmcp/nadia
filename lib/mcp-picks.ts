/**
 * The MCP pick list — the curated servers Nadia offers when a visitor
 * wants to add an MCP server but has no URL in hand. One data file so
 * the list stays editable: chat offers these conversationally (the
 * route renders them into her prompt) and Settings renders them as
 * tappable rows that prefill the add-server form.
 *
 * Every entry verified Dec 15, 2026 against the official MCP Registry
 * (registry.modelcontextprotocol.io), the vendor's own docs, or the
 * canonical npm package — no guesses. Deliberately EXCLUDED, because
 * they sit in Glazyr's territory (she already has a browser): every
 * browser-automation server (Playwright MCP, BrowserMCP, Puppeteer,
 * Cloudflare's Browser Run) and every web search/scraping service
 * (Exa, Tavily, Firecrawl, Brave Search, Jina, the Fetch reference
 * server). Google Maps is not here either — it is already built in.
 *
 * Honesty note baked into the entries: most hosted servers ask the
 * visitor to sign in when they connect, and Nadia's v1 add-flow
 * (name + URL, no credentials — see lib/person.ts) cannot complete a
 * sign-in yet. DeepWiki is the exception that works keyless today.
 */
export interface McpPick {
  /** Display name — also the name saved into the person's profile. */
  name: string
  /** One plain line: what this server lets Nadia do for the person. */
  description: string
  /** Where the visitor reads more: the registry page or canonical npm/docs page. */
  link: string
  kind: 'remote' | 'local'
  /** Remote picks only: the hosted endpoint the add-flow prefills. */
  url?: string
  /** Local picks only: the install command (they run on the person's own computer, so the web add-form cannot add them — the row links out instead). */
  installHint?: string
  /** Plain-words caveat shown with the pick (usually the sign-in reality). */
  note?: string
}

const SIGN_IN_NOTE = 'Asks you to sign in with the service when it connects — that sign-in is not wired up in Nadia yet, so it may not connect until it is.'

export const MCP_PICKS: McpPick[] = [
  {
    name: 'DeepWiki',
    description: 'Ask questions about any public GitHub repository and get answers from its code and docs.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/io.github.CognitionAI/deepwiki',
    kind: 'remote',
    url: 'https://mcp.deepwiki.com/mcp',
    note: 'Works right away, no sign-in — Nadia already calls it herself.',
  },
  {
    name: 'GitHub',
    description: 'Work with your repositories, issues, and pull requests on GitHub.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/io.github.github/github-mcp-server',
    kind: 'remote',
    url: 'https://api.githubcopilot.com/mcp/',
    note: SIGN_IN_NOTE,
  },
  {
    name: 'Notion',
    description: 'Search, read, and update pages and databases in your Notion workspace.',
    link: 'https://developers.notion.com/docs/mcp',
    kind: 'remote',
    url: 'https://mcp.notion.com/mcp',
    note: SIGN_IN_NOTE,
  },
  {
    name: 'Linear',
    description: 'Track and update issues and projects in Linear.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/app.linear/linear',
    kind: 'remote',
    url: 'https://mcp.linear.app/mcp',
    note: SIGN_IN_NOTE,
  },
  {
    name: 'Slack',
    description: 'Search and post in your Slack workspace.',
    link: 'https://docs.slack.dev/',
    kind: 'remote',
    url: 'https://mcp.slack.com/mcp',
    note: 'Needs a Slack app your workspace admin approves first — the most involved setup on this list, and its sign-in is not wired up in Nadia yet.',
  },
  {
    name: 'Sentry',
    description: 'Look up the errors and issues Sentry has captured for your apps.',
    link: 'https://docs.sentry.io/',
    kind: 'remote',
    url: 'https://mcp.sentry.dev/mcp',
    note: SIGN_IN_NOTE,
  },
  {
    name: 'Stripe',
    description: 'Look up payments, customers, and invoices in Stripe.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/com.stripe/mcp',
    kind: 'remote',
    url: 'https://mcp.stripe.com',
    note: SIGN_IN_NOTE,
  },
  {
    name: 'Supabase',
    description: 'Work with your Supabase project — database, auth, and storage.',
    link: 'https://supabase.com/docs',
    kind: 'remote',
    url: 'https://mcp.supabase.com/mcp',
    note: SIGN_IN_NOTE,
  },
  {
    name: 'Neon',
    description: 'Manage Neon Postgres databases and run queries.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/com.neon/mcp',
    kind: 'remote',
    url: 'https://mcp.neon.tech/mcp',
    note: SIGN_IN_NOTE,
  },
  {
    name: 'Figma',
    description: 'Read designs, components, and variables from Figma files.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/com.figma.mcp/mcp',
    kind: 'remote',
    url: 'https://mcp.figma.com/mcp',
    note: SIGN_IN_NOTE,
  },
  {
    name: 'Cloudflare',
    description: 'Work with your Cloudflare account — Workers, DNS, storage, and the rest of the API.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/com.cloudflare.mcp/mcp',
    kind: 'remote',
    url: 'https://mcp.cloudflare.com/mcp',
    note: SIGN_IN_NOTE,
  },
  {
    name: 'Context7',
    description: 'Pull up-to-date documentation for libraries and frameworks while you code.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/io.github.upstash/context7',
    kind: 'remote',
    url: 'https://mcp.context7.com/mcp',
    note: 'Works best with a free Context7 API key, which the add-form cannot carry yet.',
  },
  {
    name: 'Asana',
    description: 'Read and update tasks and projects in Asana.',
    link: 'https://developers.asana.com/',
    kind: 'remote',
    url: 'https://mcp.asana.com/v2/mcp',
    note: 'Needs an Asana app registered for sign-in first — its sign-in is not wired up in Nadia yet.',
  },
  {
    name: 'Atlassian',
    description: 'Work with Jira issues and Confluence pages.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/com.atlassian/atlassian-mcp-server',
    kind: 'remote',
    url: 'https://mcp.atlassian.com/v2/mcp',
    note: SIGN_IN_NOTE,
  },
  {
    name: 'Memory',
    description: 'A persistent knowledge-graph memory a local agent can read and write.',
    link: 'https://www.npmjs.com/package/@modelcontextprotocol/server-memory',
    kind: 'local',
    installHint: 'npx -y @modelcontextprotocol/server-memory',
    note: 'Runs on your own computer — for desktop MCP apps, not the web form here.',
  },
  {
    name: 'Sequential Thinking',
    description: 'A structured scratchpad for step-by-step problem solving.',
    link: 'https://www.npmjs.com/package/@modelcontextprotocol/server-sequential-thinking',
    kind: 'local',
    installHint: 'npx -y @modelcontextprotocol/server-sequential-thinking',
    note: 'Runs on your own computer — for desktop MCP apps, not the web form here.',
  },
  {
    name: 'Filesystem',
    description: 'Lets a local agent read and write files in folders you allow.',
    link: 'https://www.npmjs.com/package/@modelcontextprotocol/server-filesystem',
    kind: 'local',
    installHint: 'npx -y @modelcontextprotocol/server-filesystem',
    note: 'Runs on your own computer — for desktop MCP apps, not the web form here.',
  },
]

/**
 * The pick list as a system-prompt block for the chat route. Kept
 * compact: name, one line, the exact [SETTING:] payload for remote
 * picks, and the link. The conduct rules live here too so chat and
 * the charter never drift apart.
 */
export function mcpPicksPromptBlock(): string {
  const remote = MCP_PICKS.filter((pick) => pick.kind === 'remote')
  const local = MCP_PICKS.filter((pick) => pick.kind === 'local')
  const lines = remote.map((pick) => {
    const note = pick.note ? ` (${pick.note})` : ''
    return `- ${pick.name} — ${pick.description} To add it for them, end with [SETTING: mcpServer = ${pick.name} | ${pick.url}]. More about it: ${pick.link}.${note}`
  })
  const localLine = local.map((pick) => `${pick.name} — ${pick.description} Install: ${pick.installHint}; more: ${pick.link}`).join('\n')
  return `\n\n## MCP servers you can offer (the pick list)\nWhen a visitor wants to add an MCP server but has no URL in hand — in the interview or in conversation — do not leave them at a blank name-and-URL ask: offer picks from this list. In speech, name at most three that fit their goal, each with its one-line description; offer more only if they ask. If they pick one of the hosted servers below, set it with the exact [SETTING: mcpServer = ...] line given for it. Be honest about sign-in: most hosted picks ask the person to sign in when the server connects, and that sign-in is not wired up in you yet, so the server may not connect until it is — DeepWiki is the exception, it needs no sign-in and works today. Never invent a server, a URL, or a capability that is not on this list.\n${lines.join('\n')}\nThree more picks run on the person's own computer, so they cannot be added through you — mention them only if the person asks about local tools:\n${localLine}`
}
