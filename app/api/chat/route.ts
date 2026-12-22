import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import {
  FREE_TIER_HOUSE_REPLIES_PER_MONTH,
  getPersonHome,
  getPersonUsage,
  incrementHouseChatUsage,
  recordSetupNudge,
  savePersonProfile,
} from '@/lib/people'
import { getMcpOAuth, getMcpToken, markMcpOAuthNeedsReconnect, saveMcpOAuth } from '@/lib/secrets'
import { OAuthTokenError, refreshOAuthTokens } from '@/lib/mcp-oauth'
import { McpClient, type McpServerConfig } from '@/lib/mcp'
import { resolveToolName } from '@/lib/tool-resolve'
import { deepWikiMissRedirect } from '@/lib/deepwiki-miss'
import { personKeyFromEmail, type McpServerEntry } from '@/lib/person'
import { resolveCoreMode } from '@/lib/core-mode'
import { HOUSE_CALENDAR_SLUG, buildHouseCalendarConfig, recoverHouseCalendarConfig } from '@/lib/house-calendar'
import { notifyBooking, notifyMessage } from '@/lib/notify'
import { extractChartSpec, isChartGrounded, safeEmitLength, type ChartSpec } from '@/lib/chart'
import { extractChoices, extractMemoryProposal, extractSettingProposal } from '@/lib/reply-markers'
import { buildChatPromptContext } from '@/lib/chat-prompt'

export const runtime = 'nodejs'
export const maxDuration = 60

function isMessage(value: unknown): value is { role: 'user' | 'assistant'; content: string } {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string' && item.content.length > 0 && item.content.length <= 2000
}

/**
 * The front-desk message tool: a LOCAL tool, answered by the chat
 * route itself (it emails Will via lib/notify.ts) — no MCP server
 * behind it. Registered in every tool registry under the 'house'
 * slug so every visitor, signed-in or not, can leave a message.
 */
const LEAVE_MESSAGE_TOOL = {
  type: 'function',
  function: {
    name: 'house__leave_message_for_will',
    description:
      "[Front desk] Leave a message for Will, the studio owner — emails him the visitor's name, contact, and topic. Use it when a visitor asks to leave a message, or when an appointment cannot be booked (no calendar connected, no fitting slot, a booking failure). Collect the name and topic first, and a contact (email or phone) whenever they will give one.",
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: "The visitor's name." },
        topic: { type: 'string', description: 'What the message is about, in a sentence.' },
        contact: { type: 'string', description: 'How Will can reach them — an email or phone number, if they gave one.' },
      },
      required: ['name', 'topic'],
    },
  },
}

/** A spoken-style label for a booking's start: Google's calendar times are naive local wall times (no offset, no Z), already expressed in the booking's timezone — so the label is built from the components as written, weekday included, with no zone conversion. */
function bookingWhenLabel(startTime: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(startTime)
  if (!match) return startTime
  const [, year, month, day, hour, minute] = match
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  const weekday = weekdays[new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCDay()]
  let hourNumber = Number(hour)
  const meridiem = hourNumber >= 12 ? 'PM' : 'AM'
  hourNumber = hourNumber % 12 || 12
  return `${weekday}, ${months[Number(month) - 1]} ${Number(day)} at ${hourNumber}:${minute} ${meridiem}`
}

// Tool registry cache: handshaking every MCP server before the first
// token cost seconds on EVERY message. Tool lists barely change, so a
// registry is built once per server set and reused across requests
// (10-minute TTL); the clients that listed the tools stay connected in
// the entry, and a call that fails on a stale session reconnects and
// retries once.
type ToolRegistry = {
  builtAt: number
  openAiTools: unknown[]
  toolRegistry: Map<string, { serverSlug: string; toolName: string }>
  configs: Map<string, McpServerConfig>
  clients: Map<string, McpClient>
  callChains: Map<string, Promise<unknown>>
  houseGlazyrMissing: boolean
  houseCalendarMissing: boolean
}
const REGISTRY_TTL_MS = 10 * 60 * 1000
const DEGRADED_REGISTRY_TTL_MS = 30 * 1000
const GLAZYR_BUILD_ATTEMPTS = 3
const GLAZYR_RETRY_DELAYS_MS = [500, 1500]
const registryCache = new Map<string, ToolRegistry>()
const registryBuilds = new Map<string, Promise<ToolRegistry>>()

function registryRetryDelay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function registryCacheKey(configs: McpServerConfig[]): string {
  return configs
    .map((config) => `${config.slug}|${config.url}|${config.cacheTag ?? ''}|${config.headers ? Object.keys(config.headers).sort().join(',') : ''}`)
    .join(';;')
}

async function buildToolRegistry(configs: McpServerConfig[]): Promise<ToolRegistry> {
  const entry: ToolRegistry = {
    builtAt: Date.now(),
    openAiTools: [],
    toolRegistry: new Map(),
    configs: new Map(configs.map((config) => [config.slug, config])),
    clients: new Map(),
    callChains: new Map(),
    houseGlazyrMissing: false,
    houseCalendarMissing: false,
  }
  const failures = new Map<string, string>()
  const loadServer = async (config: McpServerConfig): Promise<void> => {
    const client = new McpClient(config)
    await client.connect()
    const tools = await client.listTools()
    if (!tools.length) throw new Error(`${config.name} answered with no tools`)
    entry.clients.set(config.slug, client)
    for (const tool of tools) {
      const exposed = `${config.slug}__${tool.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
      if (entry.toolRegistry.has(exposed)) continue
      entry.toolRegistry.set(exposed, { serverSlug: config.slug, toolName: tool.name })
      entry.openAiTools.push({
        type: 'function',
        function: {
          name: exposed,
          description: `[${config.name}] ${tool.description ?? tool.name}`,
          parameters: tool.inputSchema ?? { type: 'object', properties: {} },
        },
      })
    }
  }
  await Promise.all(configs.map(async (config) => {
    const attempts = config.slug === 'glazyr' ? GLAZYR_BUILD_ATTEMPTS : 1
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        await loadServer(config)
        failures.delete(config.slug)
        return
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        failures.set(config.slug, message)
        if (config.slug === 'glazyr') {
          console.error(`[chat] glazyr handshake failed during registry build (attempt ${attempt}/${attempts}): ${message}`)
          if (attempt < attempts) await registryRetryDelay(GLAZYR_RETRY_DELAYS_MS[attempt - 1] ?? 1500)
        }
      }
    }
  }))
  entry.toolRegistry.set('house__leave_message_for_will', { serverSlug: 'house', toolName: 'leave_message_for_will' })
  entry.openAiTools.push(LEAVE_MESSAGE_TOOL)
  entry.houseGlazyrMissing = configs.some((config) => config.slug === 'glazyr') && !entry.clients.has('glazyr')
  entry.houseCalendarMissing = configs.some((config) => config.slug === HOUSE_CALENDAR_SLUG) && !entry.clients.has(HOUSE_CALENDAR_SLUG)
  console.log(`[chat] tool registry built: servers in [${[...entry.clients.keys()].join(', ')}]${failures.size ? `; failed: ${[...failures].map(([slug, message]) => `${slug} (${message})`).join(', ')}` : ''}${entry.houseGlazyrMissing ? '; house Glazyr MISSING — degraded registry, brief cache only' : ''}${entry.houseCalendarMissing ? '; house calendar MISSING — degraded registry, brief cache only' : ''}`)
  return entry
}

async function getToolRegistry(configs: McpServerConfig[]): Promise<ToolRegistry> {
  const key = registryCacheKey(configs)
  const cached = registryCache.get(key)
  const ttl = cached?.houseGlazyrMissing || cached?.houseCalendarMissing ? DEGRADED_REGISTRY_TTL_MS : REGISTRY_TTL_MS
  if (cached && Date.now() - cached.builtAt < ttl) return cached
  const pending = registryBuilds.get(key)
  if (pending) return pending
  const build = buildToolRegistry(configs)
    .then((entry) => {
      if (registryCache.size >= 64) {
        const oldest = registryCache.keys().next().value
        if (oldest) registryCache.delete(oldest)
      }
      registryCache.set(key, entry)
      return entry
    })
    .finally(() => { registryBuilds.delete(key) })
  registryBuilds.set(key, build)
  return build
}

async function callRegisteredTool(
  entry: ToolRegistry,
  registered: { serverSlug: string; toolName: string },
  args: Record<string, unknown>,
): Promise<string> {
  const attempt = async (): Promise<string> => {
    let client = entry.clients.get(registered.serverSlug)
    if (!client) {
      const config = entry.configs.get(registered.serverSlug)
      if (!config) throw new Error('tool server is not configured')
      client = new McpClient(config)
      await client.connect()
      entry.clients.set(registered.serverSlug, client)
    }
    try {
      return await client.callTool(registered.toolName, args)
    } catch (reason) {
      entry.clients.delete(registered.serverSlug)
      const config = entry.configs.get(registered.serverSlug)
      if (!config) throw reason
      const fresh = new McpClient(config)
      await fresh.connect()
      entry.clients.set(registered.serverSlug, fresh)
      return await fresh.callTool(registered.toolName, args)
    }
  }
  const previous = entry.callChains.get(registered.serverSlug) ?? Promise.resolve()
  const run = previous.then(attempt, attempt)
  entry.callChains.set(registered.serverSlug, run.catch(() => undefined))
  return run
}

/** An upstream chat endpoint answered non-OK. */
class UpstreamFailure extends Error {
  status: number
  body: string
  constructor(status: number, body: string) {
    super(`upstream answered ${status}`)
    this.status = status
    this.body = body
  }
}

/** The visitor went away mid-generation; unwind without an error. */
class ClientGoneError extends Error {}

export async function POST(request: Request) {
  // Nadia Core rebuild, Phase 0: per-request core selection flag.
  // Defaults to 'legacy' for everyone; the 'core' path is not wired
  // yet, so both modes run the legacy implementation below.
  const coreMode = resolveCoreMode(request)
  console.info(`[chat] core mode: ${coreMode}`)

  const baseUrl = process.env.LLM_BASE_URL
  const houseKey = process.env.LLM_API_KEY
  if (!baseUrl || !houseKey) return NextResponse.json({ error: 'Nadia’s chat service is not configured.' }, { status: 503 })

  let payload: unknown
  try { payload = await request.json() } catch { return NextResponse.json({ error: 'Please send a valid message.' }, { status: 400 }) }
  const messages = (payload as { messages?: unknown })?.messages
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 24 || !messages.every(isMessage) || messages.at(-1)?.role !== 'user') {
    return NextResponse.json({ error: 'Please send a valid message.' }, { status: 400 })
  }

  const session = await auth()
  const rawName = session?.user?.name ?? ''
  const firstName = rawName.replace(/[^A-Za-zÀ-ÿ' -]/g, '').trim().split(' ')[0]?.slice(0, 30)
  const email = session?.user?.email ?? ''

  // /api/chat runs strictly on the house brain for everyone (signed-in
  // or anonymous). Personal LLM keys stay in the visitor's browser and
  // call the provider directly — Nadia's server never receives or
  // stores them.
  if (email) {
    const usage = await getPersonUsage(email)
    const tierLeft = FREE_TIER_HOUSE_REPLIES_PER_MONTH - usage.houseChatReplies
    if (tierLeft <= 0) {
      return NextResponse.json(
        { error: 'You’ve used this month’s free chats. Add an LLM key of your own in Settings — it stays in your browser and goes straight to the provider.', code: 'free_tier_exhausted' },
        { status: 402 },
      )
    }
  }

  let promptContext
  try {
    promptContext = await buildChatPromptContext({
      email,
      firstName,
      mode: 'house',
      messages,
    })
  } catch {
    return NextResponse.json({ error: 'Nadia’s chat service is not configured.' }, { status: 503 })
  }
  const { savedServers, pendingSetupOffer, groundedContextTexts, buildSystemContent } = promptContext

  const houseEndpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`
  const houseModel = 'google/gemini-2.5-flash'

  // Tool loop registry: the MCP servers this conversation may call.
  const serverConfigs: McpServerConfig[] = [
    { slug: 'deepwiki', name: 'DeepWiki', url: 'https://mcp.deepwiki.com/mcp' },
  ]
  const mapsKey = process.env.GOOGLE_MAPS_API_KEY?.trim()
  if (mapsKey) {
    serverConfigs.push({ slug: 'googlemaps', name: 'Google Maps', url: 'https://mapstools.googleapis.com/mcp', headers: { 'X-Goog-Api-Key': mapsKey } })
  }
  const glazyrUrl = process.env.GLAZYR_MCP_URL?.trim()
  if (glazyrUrl) {
    const glazyrToken = process.env.GLAZYR_MCP_TOKEN?.trim()
    serverConfigs.push({
      slug: 'glazyr',
      name: 'Glazyr',
      url: glazyrUrl,
      ...(glazyrToken ? { headers: { authorization: `Bearer ${glazyrToken}` } } : {}),
    })
  }
  const houseCalendar = await buildHouseCalendarConfig().catch((reason) => {
    console.error('[chat] house calendar config could not be built:', reason instanceof Error ? reason.message : reason)
    return null
  })
  if (houseCalendar) {
    serverConfigs.push({
      slug: HOUSE_CALENDAR_SLUG,
      name: houseCalendar.name,
      url: houseCalendar.url,
      headers: { authorization: `Bearer ${houseCalendar.accessToken}` },
      cacheTag: houseCalendar.cacheTag,
    })
  }
  const slugForServer = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'server'
  const houseSlugs = new Set(serverConfigs.map((config) => config.slug))
  const setOAuthReconnectFlag = async (server: McpServerEntry, needs: boolean): Promise<void> => {
    if (!email || server.oauthNeedsReconnect === needs) return
    server.oauthNeedsReconnect = needs
    const fresh = await getPersonHome(email)
    const entry = fresh.mcpServers.find((candidate) => candidate.url === server.url)
    if (entry && entry.oauthNeedsReconnect !== needs) {
      entry.oauthNeedsReconnect = needs
      await savePersonProfile(email, fresh)
    }
  }
  const buildSavedServerConfigs = async (forceRefreshUrls: ReadonlySet<string>): Promise<McpServerConfig[]> => {
    const configs: McpServerConfig[] = []
    const usedSlugs = new Set(houseSlugs)
    for (const saved of savedServers) {
      const slug = slugForServer(saved.name)
      if (usedSlugs.has(slug)) continue
      usedSlugs.add(slug)
      let headers: Record<string, string> | undefined
      let cacheTag: string | undefined
      let skip = false
      if (saved.oauthRef && email) {
        const record = await getMcpOAuth(email, saved.url)
        if (!record) {
          console.error(`[chat] saved MCP server ${saved.name} carries an OAuth ref that could not be read — falling back to its pasted token if it has one`)
        } else if (record.status === 'needs-reconnect') {
          console.error(`[chat] MCP server ${saved.name} is marked needs-reconnect — skipped until the person reconnects it in Settings`)
          skip = true
        } else {
          const force = forceRefreshUrls.has(saved.url)
          const expiresSoon = record.expiresAt ? Date.parse(record.expiresAt) < Date.now() + 60_000 : false
          if (!expiresSoon && !force) {
            headers = { authorization: `Bearer ${record.accessToken}` }
            cacheTag = `oauth:${personKeyFromEmail(email).slice(0, 8)}:${record.expiresAt ?? record.connectedAt}`
          } else if (!record.refreshToken) {
            console.error(`[chat] OAuth access for ${saved.name} has expired with no refresh token — marking it needs-reconnect`)
            await markMcpOAuthNeedsReconnect(email, saved.url)
            await setOAuthReconnectFlag(saved, true)
            skip = true
          } else {
            try {
              const active = await refreshOAuthTokens(record)
              await saveMcpOAuth(email, saved.url, active).catch(() => {
                console.error(`[chat] refreshed OAuth tokens for ${saved.name} could not be saved — the new token serves this turn only`)
              })
              await setOAuthReconnectFlag(saved, false)
              headers = { authorization: `Bearer ${active.accessToken}` }
              cacheTag = `oauth:${personKeyFromEmail(email).slice(0, 8)}:${active.expiresAt ?? active.connectedAt}`
            } catch (reason) {
              if (reason instanceof OAuthTokenError && (reason.status === 400 || reason.status === 401)) {
                console.error(`[chat] OAuth refresh for ${saved.name} was rejected by the provider (${reason.oauthError ?? 'no error code'}) — marking it needs-reconnect in Settings`)
                await markMcpOAuthNeedsReconnect(email, saved.url)
                await setOAuthReconnectFlag(saved, true)
              } else {
                console.error(`[chat] OAuth refresh for ${saved.name} could not reach the provider — skipping it for this turn, the next turn retries`)
              }
              skip = true
            }
          }
        }
      }
      if (!headers && !skip && saved.tokenRef && email) {
        const token = await getMcpToken(email, saved.url)
        if (token) {
          headers = { authorization: `Bearer ${token}` }
          cacheTag = saved.tokenRef
        } else {
          console.error(`[chat] saved MCP server ${saved.name} carries a token ref that could not be read — connecting without it`)
        }
      }
      if (skip) continue
      configs.push({ slug, name: saved.name, url: saved.url, ...(headers ? { headers } : {}), ...(cacheTag ? { cacheTag } : {}) })
    }
    return configs
  }
  let savedConfigs = await buildSavedServerConfigs(new Set())
  let registry = await getToolRegistry([...serverConfigs, ...savedConfigs])
  const missingOAuth = savedServers.filter((saved) => {
    if (!saved.oauthRef) return false
    const config = savedConfigs.find((candidate) => candidate.url === saved.url)
    if (!config) return false
    return !registry.clients.has(config.slug)
  })
  if (missingOAuth.length) {
    savedConfigs = await buildSavedServerConfigs(new Set(missingOAuth.map((saved) => saved.url)))
    registry = await getToolRegistry([...serverConfigs, ...savedConfigs])
  }
  if (houseCalendar && !registry.clients.has(HOUSE_CALENDAR_SLUG)) {
    const recovered = await recoverHouseCalendarConfig().catch((reason) => {
      console.error('[chat] house calendar recovery could not run:', reason instanceof Error ? reason.message : reason)
      return null
    })
    if (recovered) {
      const index = serverConfigs.findIndex((config) => config.slug === HOUSE_CALENDAR_SLUG)
      if (index >= 0) {
        serverConfigs[index] = {
          slug: HOUSE_CALENDAR_SLUG,
          name: recovered.name,
          url: recovered.url,
          headers: { authorization: `Bearer ${recovered.accessToken}` },
          cacheTag: recovered.cacheTag,
        }
        registry = await getToolRegistry([...serverConfigs, ...savedConfigs])
      }
    }
  }
  const openAiTools = registry.openAiTools

  const calendarContext = !houseCalendar
    ? `\n\n## Will's calendar right now\nWill's calendar is NOT connected, so you cannot check availability or book appointments in this conversation. If a visitor wants time with Will, take a message instead (name, contact, topic) with the leave-a-message tool — that is how appointments start until the calendar is connected. Never pretend you checked his calendar.`
    : registry.clients.has(HOUSE_CALENDAR_SLUG)
      ? `\n\n## Will's calendar right now\nWill's business calendar IS connected to this conversation — its tools are listed with your other tools (they belong to "Will's Calendar"). Use them to check availability and book appointments, exactly as your charter's booking section describes.`
      : `\n\n## Will's calendar right now\nWill's calendar is connected in Settings but did not answer just now, so you have NO calendar tools in this conversation. Do not offer to check times or book — take a message instead (name, contact, topic) with the leave-a-message tool, and tell the visitor Will will confirm a time when he replies.`

  const isSnapshotTurn = (messages.at(-1)?.content ?? '').startsWith('[Snapshot]')
  const systemContent = buildSystemContent({
    hasTools: openAiTools.length > 0,
    calendarContext,
    isSnapshotTurn,
  })
  const convo: Record<string, unknown>[] = [
    { role: 'system', content: systemContent },
    ...messages,
  ]

  const encoder = new TextEncoder()
  let clientGone = false
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: Record<string, unknown>) => {
        if (clientGone) return
        try { controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)) } catch { clientGone = true }
      }
      const fail = (message: string, code?: string) => {
        send({ type: 'error', error: message, ...(code ? { code } : {}) })
      }
      const finish = () => { try { controller.close() } catch { /* already closed */ } }

      let frontDeskEmailOutcome: { sent: boolean } | null = null
      const runLeaveMessage = async (toolArgs: Record<string, unknown>): Promise<string> => {
        const name = typeof toolArgs.name === 'string' ? toolArgs.name.trim() : ''
        const topic = typeof toolArgs.topic === 'string' ? toolArgs.topic.trim() : ''
        const contact = typeof toolArgs.contact === 'string' && toolArgs.contact.trim() ? toolArgs.contact.trim() : undefined
        if (!name || !topic) return 'The message was NOT taken: a name and a topic are both required. Ask the visitor for the missing piece, then call the tool again.'
        if (frontDeskEmailOutcome) {
          return frontDeskEmailOutcome.sent
            ? `Already covered: a summary email about this visitor is already on its way to Will from this conversation, and it includes what they told you. Confirm to ${name} that Will has their message — do not send another.`
            : "Already attempted: the email to Will was tried once in this conversation and could NOT be sent — the email notification is not working on this deployment right now. Do not claim the message was delivered. Tell the visitor plainly, apologize, and give them Will's email address, will@glazyr.com, so they can reach him directly."
        }
        const result = await notifyMessage({ name, topic, ...(contact ? { contact } : {}) })
        frontDeskEmailOutcome = { sent: result.sent }
        if (result.sent) return `Message delivered: an email with ${name}'s message${contact ? ` and their contact (${contact})` : ''} is on its way to Will now. Confirm that to the visitor, warmly and briefly.`
        console.error('[chat] leave-message email did not send:', result.reason ?? 'unknown')
        return "The message could NOT be emailed to Will — the email notification is not working on this deployment right now. Tell the visitor plainly, apologize, and give them Will's email address, will@glazyr.com, so they can reach him directly. Do not claim the message was delivered."
      }
      const bookingEmailNote = async (toolArgs: Record<string, unknown>): Promise<string> => {
        if (frontDeskEmailOutcome) {
          return frontDeskEmailOutcome.sent
            ? '\n\n[Front desk note: a summary email about this visitor is already on its way to Will from this conversation — no second email was sent. Just confirm the booking.]'
            : "\n\n[Front desk note: the booking IS real and on his calendar, but the email to Will was already attempted once in this conversation and could NOT be sent — email notification is not working on this deployment right now. Confirm the booking, and also give the visitor Will's email, will@glazyr.com, in case they want to reach him directly.]"
        }
        const summary = typeof toolArgs.summary === 'string' ? toolArgs.summary : ''
        const parsed = /^Appointment:\s*(.+?)\s*[—–-]\s*(.+)$/.exec(summary)
        const description = typeof toolArgs.description === 'string' ? toolArgs.description : ''
        const attendees = Array.isArray(toolArgs.attendees) ? toolArgs.attendees : []
        const attendeeEmail = attendees
          .map((attendee) => (attendee && typeof attendee === 'object' ? (attendee as { email?: unknown }).email : undefined))
          .find((value): value is string => typeof value === 'string' && value.includes('@'))
        const contact = attendeeEmail ?? /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(description)?.[0]
        const startTime = typeof toolArgs.startTime === 'string' ? toolArgs.startTime : ''
        const result = await notifyBooking({
          visitorName: parsed?.[1] ?? 'A visitor',
          topic: parsed?.[2] ?? (summary || 'Appointment with Will'),
          ...(contact ? { contact } : {}),
          ...(startTime ? { whenLabel: bookingWhenLabel(startTime), startTime } : {}),
          timeZone: typeof toolArgs.timeZone === 'string' ? toolArgs.timeZone : 'America/Chicago',
          ...(summary ? { eventSummary: summary } : {}),
        })
        frontDeskEmailOutcome = { sent: result.sent }
        if (result.sent) return '\n\n[Front desk note: the booking summary email to Will was sent automatically. Do not mention the email unless the visitor asks — just confirm the booking.]'
        console.error('[chat] booking summary email did not send:', result.reason ?? 'unknown')
        return "\n\n[Front desk note: the booking IS real and on his calendar, but the summary email to Will could NOT be sent — email notification is not working on this deployment right now. Confirm the booking, and also give the visitor Will's email, will@glazyr.com, in case they want to reach him directly.]"
      }

      const runGeneration = async (
        attemptConvo: Record<string, unknown>[],
      ): Promise<{ text: string; emitted: number; toolTexts: string[] }> => {
        const toolTexts: string[] = []
        for (let round = 0; round <= 3; round += 1) {
          if (request.signal.aborted) { clientGone = true; throw new ClientGoneError() }
          const upstream = await fetch(houseEndpoint, {
            method: 'POST',
            headers: { authorization: `Bearer ${houseKey}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              model: houseModel,
              messages: attemptConvo,
              temperature: 0.65,
              max_tokens: 480,
              stream: true,
              ...(openAiTools.length ? { tools: openAiTools, tool_choice: 'auto' } : {}),
            }),
            signal: AbortSignal.timeout(45000),
            cache: 'no-store',
          })
          if (!upstream.ok || !upstream.body) {
            const errorBody = upstream.body ? (await upstream.text().catch(() => '')).slice(0, 600) : ''
            throw new UpstreamFailure(upstream.status, errorBody)
          }
          let roundText = ''
          let emitted = 0
          let sawToolDelta = false
          const toolMap = new Map<number, { id: string; name: string; args: string; extra?: unknown }>()
          const reader = upstream.body.getReader()
          const decoder = new TextDecoder()
          let sseBuffer = ''
          let streamDone = false
          while (!streamDone) {
            const { done, value } = await reader.read()
            if (done) break
            if (clientGone) { try { await reader.cancel() } catch { /* already closed */ } throw new ClientGoneError() }
            sseBuffer += decoder.decode(value, { stream: true })
            let newline = -1
            while ((newline = sseBuffer.indexOf('\n')) >= 0) {
              const line = sseBuffer.slice(0, newline).trim()
              sseBuffer = sseBuffer.slice(newline + 1)
              if (!line.startsWith('data:')) continue
              const dataText = line.slice(5).trim()
              if (dataText === '[DONE]') { streamDone = true; break }
              let chunk: { choices?: { delta?: Record<string, unknown> }[] }
              try { chunk = JSON.parse(dataText) as typeof chunk } catch { continue }
              const delta = chunk?.choices?.[0]?.delta
              if (!delta) continue
              if (typeof delta.content === 'string' && delta.content) {
                roundText += delta.content
                if (!sawToolDelta) {
                  const safe = safeEmitLength(roundText)
                  if (safe > emitted) {
                    send({ type: 'delta', text: roundText.slice(emitted, safe) })
                    emitted = safe
                  }
                }
              }
              if (Array.isArray(delta.tool_calls)) {
                sawToolDelta = true
                for (const rawCall of delta.tool_calls as Record<string, unknown>[]) {
                  const index = typeof rawCall.index === 'number' ? rawCall.index : 0
                  const entry = toolMap.get(index) ?? { id: '', name: '', args: '', extra: undefined as unknown }
                  if (typeof rawCall.id === 'string' && rawCall.id) entry.id = rawCall.id
                  const fn = (rawCall.function ?? {}) as Record<string, unknown>
                  if (typeof fn.name === 'string') entry.name += fn.name
                  if (typeof fn.arguments === 'string') entry.args += fn.arguments
                  if (rawCall.extra_content && typeof rawCall.extra_content === 'object') entry.extra = rawCall.extra_content
                  toolMap.set(index, entry)
                }
              }
            }
          }
          const toolCalls = [...toolMap.values()].filter((call) => call.name)
          if (toolCalls.length && round < 3) {
            attemptConvo.push({
              role: 'assistant',
              content: roundText || null,
              tool_calls: toolCalls.map((call, index) => ({
                id: call.id || `call_${round}_${index}`,
                type: 'function',
                function: { name: call.name, arguments: call.args || '{}' },
                ...(call.extra ? { extra_content: call.extra } : {}),
              })),
            })
            for (const call of toolCalls) {
              let args: Record<string, unknown> = {}
              try { args = JSON.parse(call.args || '{}') as Record<string, unknown> } catch { args = {} }
              let registered: { serverSlug: string; toolName: string } | undefined
              const resolution = resolveToolName(registry.toolRegistry, call.name)
              if (resolution.kind === 'resolved') {
                registered = resolution.entry
                if (resolution.rule === 'raw-name') {
                  console.log(`[chat] tool name resolved by raw-name fallback: ${call.name} -> ${resolution.exposed}`)
                } else if (resolution.rule === 'slug-normalized') {
                  console.log(`[chat] tool name resolved by slug-normalized fallback: ${call.name} -> ${resolution.exposed}`)
                }
              } else if (resolution.kind === 'ambiguous') {
                console.error(`[chat] tool name ${call.name} matches more than one registered tool (${resolution.candidates.join(', ')}) — not dispatching`)
              }
              let content: string
              if (!registered) {
                content = `That tool (${call.name}) is not available.`
              } else if (registered.serverSlug === 'house') {
                content = await runLeaveMessage(args)
              } else {
                let failureText: string | null = null
                try {
                  content = await callRegisteredTool(registry, registered, args)
                } catch (reason) {
                  failureText = reason instanceof Error ? reason.message : 'unknown error'
                  content = `The tool failed: ${failureText}. Tell the visitor what you could not check.`
                }
                const redirect = deepWikiMissRedirect({
                  serverSlug: registered.serverSlug,
                  resultText: failureText ?? content,
                  repoName: typeof args.repoName === 'string' ? args.repoName : undefined,
                  registry,
                })
                if (redirect) {
                  console.log(`[chat] deepwiki miss → github redirect: ${typeof args.repoName === 'string' ? args.repoName : registered.toolName} via ${redirect.githubSlug}`)
                  content = failureText !== null
                    ? `DeepWiki reported an error: ${failureText}\n\n${redirect.directive}`
                    : `${content}\n\n${redirect.directive}`
                }
                if (failureText === null && registered.serverSlug === HOUSE_CALENDAR_SLUG && registered.toolName === 'create_event') {
                  content += await bookingEmailNote(args)
                }
              }
              toolTexts.push(content)
              attemptConvo.push({ role: 'tool', tool_call_id: call.id || '', content })
            }
            if (emitted > 0) send({ type: 'reset' })
            continue
          }
          return { text: roundText, emitted, toolTexts }
        }
        return { text: '', emitted: 0, toolTexts }
      }

      try {
        let finalText: string | null = null
        let finalEmitted = 0
        let finalToolTexts: string[] = []
        try {
          const result = await runGeneration(convo.slice())
          if (!result.text.trim()) {
            console.error(`[chat] house brain answered with an empty reply (model ${houseModel})`)
            fail('Nadia can’t reply right now. Please try again.')
            finish()
            return
          }
          finalText = result.text
          finalEmitted = result.emitted
          finalToolTexts = result.toolTexts
        } catch (err) {
          if (err instanceof ClientGoneError) { finish(); return }
          const detail = err instanceof UpstreamFailure
            ? `upstream status ${err.status}${err.body ? `: ${err.body}` : ''}`
            : err instanceof Error ? err.message : String(err)
          console.error(`[chat] house brain failed (model ${houseModel}): ${detail}`)
          fail('Nadia can’t reply right now. Please try again.')
          finish()
          return
        }
        if (clientGone) { finish(); return }
        if (!finalText || !finalText.trim()) {
          fail('Nadia can’t reply right now. Please try again.')
          finish()
          return
        }
        const withChart = extractChartSpec(finalText.trim())
        let chart: ChartSpec | null = withChart.chart
        if (chart) {
          const grounded = isChartGrounded(chart, {
            contextTexts: [
              ...groundedContextTexts,
              ...messages.map((m) => m.content),
            ],
            toolTexts: finalToolTexts,
          })
          if (!grounded) {
            console.error(`[chat] dropped ungrounded chart "${chart.title}" with values [${chart.values.join(', ')}]`)
            chart = null
          }
        }
        const withChoices = extractChoices(withChart.reply)
        const afterSetting = email ? extractSettingProposal(withChoices.reply) : { reply: withChoices.reply, setting: null }
        const extracted = email ? extractMemoryProposal(afterSetting.reply) : { reply: afterSetting.reply, proposal: null }
        const proposal = extracted.proposal
        let reply = extracted.reply
        if (!reply && chart) reply = 'Here is the chart.'
        const setting = afterSetting.setting
        let choices = withChoices.choices
        if (pendingSetupOffer && !choices.length && !setting && !proposal) {
          reply = `${reply}\n\n${pendingSetupOffer.sentence}`
          choices = pendingSetupOffer.choices
          if (email) await recordSetupNudge(email, pendingSetupOffer.id, 'offer')
        }

        const leadingTrim = finalText.length - finalText.trimStart().length
        const remaining = reply.slice(Math.max(0, finalEmitted - leadingTrim))
        if (remaining) send({ type: 'delta', text: remaining })

        let tier: { houseRepliesLeft: number } | undefined
        if (email) {
          const usage = await incrementHouseChatUsage(email)
          tier = { houseRepliesLeft: Math.max(0, FREE_TIER_HOUSE_REPLIES_PER_MONTH - usage.houseChatReplies) }
        }

        send({
          type: 'done',
          reply,
          ...(chart ? { chart } : {}),
          ...(proposal ? { memoryProposal: proposal } : {}),
          ...(setting ? { settingProposal: setting } : {}),
          ...(choices.length ? { choices } : {}),
          ...(tier ? { tier } : {}),
        })
      } catch (err) {
        console.error(`[chat] reply failed unexpectedly: ${err instanceof Error ? err.message : String(err)}`)
        fail('Nadia can’t reply right now. Please try again.')
      }
      finish()
    },
    cancel() { clientGone = true },
  })
  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
  })
}
