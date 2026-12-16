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
 * Google Calendar is not here for a different reason: the calendar
 * Nadia books into is the BUSINESS's (Will's), connected once by him
 * as a built-in (lib/house-calendar.ts) — it is the front desk's
 * booking book, not a per-visitor pick. (Google's hosted Calendar
 * MCP offers no dynamic client registration, so it could never have
 * connected through the sign-in flow below anyway.)
 *
 * Honesty note baked into the entries: hosted servers connect one of
 * three ways. DeepWiki works keyless today. Token-based servers
 * (authToken below — GitHub above all) connect with a static personal
 * token the visitor pastes into Settings, stored encrypted and sent
 * as an Authorization bearer (lib/secrets.ts); the token never goes
 * in chat. Sign-in servers (oauth below) connect with an OAuth 2.1 +
 * PKCE flow Nadia runs from Settings (lib/mcp-oauth.ts): the visitor
 * taps Connect, approves on the service's own page, and the minted
 * tokens land in the same encrypted store. Two picks — Slack and
 * Asana — offer no dynamic client registration (probed Dec 15,
 * 2026), so they still need an app pre-registered with the service
 * before any sign-in can work; their notes say so plainly.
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
  /** True when the server accepts a static bearer token the person pastes in Settings (as opposed to an OAuth sign-in). */
  authToken?: boolean
  /** True when the server connects with an OAuth sign-in the person completes from Settings (its provider offers dynamic client registration — probed Dec 15, 2026). */
  oauth?: boolean
  /** Token picks only: one line shown with the Settings token field — what token to create, with what access. */
  tokenGuidance?: string
  /** Token picks only: where the person creates the token. */
  tokenLink?: string
}

const SIGN_IN_NOTE = 'Connects with a sign-in: add it here, then tap Connect on its row and approve it on the service’s own page.'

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
    note: 'Connects with a read-only personal token you paste in Settings — the token never goes in chat.',
    authToken: true,
    tokenGuidance: 'Create a fine-grained personal access token with read-only access — repository permissions Contents, Issues, Pull requests, and Metadata, all set to Read — then paste it here. The token lives in Settings only, never in chat.',
    tokenLink: 'https://github.com/settings/personal-access-tokens/new',
  },
  {
    name: 'Notion',
    description: 'Search, read, and update pages and databases in your Notion workspace.',
    link: 'https://developers.notion.com/docs/mcp',
    kind: 'remote',
    url: 'https://mcp.notion.com/mcp',
    note: SIGN_IN_NOTE,
    oauth: true,
  },
  {
    name: 'Linear',
    description: 'Track and update issues and projects in Linear.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/app.linear/linear',
    kind: 'remote',
    url: 'https://mcp.linear.app/mcp',
    note: SIGN_IN_NOTE,
    oauth: true,
  },
  {
    name: 'Slack',
    description: 'Search and post in your Slack workspace.',
    link: 'https://docs.slack.dev/',
    kind: 'remote',
    url: 'https://mcp.slack.com/mcp',
    note: 'Needs a Slack app your workspace admin approves first — Slack offers no automatic sign-in registration, so it cannot connect through Nadia yet.',
  },
  {
    name: 'Sentry',
    description: 'Look up the errors and issues Sentry has captured for your apps.',
    link: 'https://docs.sentry.io/',
    kind: 'remote',
    url: 'https://mcp.sentry.dev/mcp',
    note: SIGN_IN_NOTE,
    oauth: true,
  },
  {
    name: 'Stripe',
    description: 'Look up payments, customers, and invoices in Stripe.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/com.stripe/mcp',
    kind: 'remote',
    url: 'https://mcp.stripe.com',
    note: 'Connects with a restricted API key you paste in Settings — the key never goes in chat.',
    authToken: true,
    tokenGuidance: 'A restricted API key with read-only access works as the token — create one in your Stripe dashboard, then paste it here.',
    tokenLink: 'https://dashboard.stripe.com/apikeys',
  },
  {
    name: 'Supabase',
    description: 'Work with your Supabase project — database, auth, and storage.',
    link: 'https://supabase.com/docs',
    kind: 'remote',
    url: 'https://mcp.supabase.com/mcp',
    note: 'Connects with a personal access token you paste in Settings — the token never goes in chat.',
    authToken: true,
    tokenGuidance: 'A personal access token works as the token — create one in your Supabase account settings, then paste it here.',
    tokenLink: 'https://supabase.com/dashboard/account/tokens',
  },
  {
    name: 'Neon',
    description: 'Manage Neon Postgres databases and run queries.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/com.neon/mcp',
    kind: 'remote',
    url: 'https://mcp.neon.tech/mcp',
    note: 'Connects with an API key you paste in Settings — the key never goes in chat.',
    authToken: true,
    tokenGuidance: 'A Neon API key works as the token — create one in your Neon console settings, then paste it here.',
    tokenLink: 'https://console.neon.tech/app/settings/api-keys',
  },
  {
    name: 'Figma',
    description: 'Read designs, components, and variables from Figma files.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/com.figma.mcp/mcp',
    kind: 'remote',
    url: 'https://mcp.figma.com/mcp',
    note: SIGN_IN_NOTE,
    oauth: true,
  },
  {
    name: 'Cloudflare',
    description: 'Work with your Cloudflare account — Workers, DNS, storage, and the rest of the API.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/com.cloudflare.mcp/mcp',
    kind: 'remote',
    url: 'https://mcp.cloudflare.com/mcp',
    note: 'Connects with an API token you paste in Settings — the token never goes in chat.',
    authToken: true,
    tokenGuidance: 'A Cloudflare API token works as the token — create one in your Cloudflare profile, then paste it here.',
    tokenLink: 'https://dash.cloudflare.com/profile/api-tokens',
  },
  {
    name: 'Context7',
    description: 'Pull up-to-date documentation for libraries and frameworks while you code.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/io.github.upstash/context7',
    kind: 'remote',
    url: 'https://mcp.context7.com/mcp',
    note: SIGN_IN_NOTE,
    oauth: true,
  },
  {
    name: 'Asana',
    description: 'Read and update tasks and projects in Asana.',
    link: 'https://developers.asana.com/',
    kind: 'remote',
    url: 'https://mcp.asana.com/v2/mcp',
    note: 'Needs an Asana app registered for sign-in first — Asana offers no automatic sign-in registration, so it cannot connect through Nadia yet.',
  },
  {
    name: 'Atlassian',
    description: 'Work with Jira issues and Confluence pages.',
    link: 'https://registry.modelcontextprotocol.io/v0/servers/com.atlassian/atlassian-mcp-server',
    kind: 'remote',
    url: 'https://mcp.atlassian.com/v2/mcp',
    note: SIGN_IN_NOTE,
    oauth: true,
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
    let token = ''
    if (pick.authToken && pick.name === 'GitHub') {
      token = ` This one connects with a token, not a sign-in: the card adds the server, and then the token itself goes into Settings — never this chat, and you must never ask for it here. Tell them GitHub wants a fine-grained personal access token with read-only repository access (Contents, Issues, Pull requests, and Metadata set to Read), and carry the creation link as a link option: Create a GitHub token -> ${pick.tokenLink}. Until the token is in Settings, GitHub is saved but cannot connect — say so plainly, and say what it unlocks once it can: you reading their repositories, issues, and pull requests directly.`
    } else if (pick.authToken) {
      token = ` This one connects with a token pasted into Settings — never this chat, and you must never ask for it here; until the token is there, the server is saved but cannot connect.`
    } else if (pick.oauth) {
      token = ` This one connects with a sign-in: the card adds the server, and then they tap Connect in Settings and approve it on the service's own page. A sign-in never happens in this chat and you cannot run it for them — say exactly that, and that once they have connected it in Settings, its tools are yours to call.`
    }
    return `- ${pick.name} — ${pick.description} To add it for them, end with [SETTING: mcpServer = ${pick.name} | ${pick.url}]. More about it: ${pick.link}.${note}${token}`
  })
  const localLine = local.map((pick) => `${pick.name} — ${pick.description} Install: ${pick.installHint}; more: ${pick.link}`).join('\n')
  return `\n\n## MCP servers you can offer (the pick list)\nWhen a visitor wants to add an MCP server but has no URL in hand — in the interview or in conversation — do not leave them at a blank name-and-URL ask: offer picks from this list. In speech, name at most three that fit their goal, each with its one-line description; offer more only if they ask. If they pick one of the hosted servers below, set it with the exact [SETTING: mcpServer = ...] line given for it. Be honest about how each one connects: token-based picks (marked in their lines) connect once the person pastes that server's token into Settings — a token never goes in this chat and you never ask for one here; sign-in picks (marked in their lines) connect when the person taps Connect in Settings and approves on the service's own page — the sign-in never happens in this chat; two picks (Slack and Asana, marked in their lines) cannot connect yet, because those services require an app registered with them first — say so plainly rather than promising they will work. DeepWiki needs nothing and works today. Never invent a server, a URL, or a capability that is not on this list.\n${lines.join('\n')}\nThree more picks run on the person's own computer, so they cannot be added through you — mention them only if the person asks about local tools:\n${localLine}`
}
