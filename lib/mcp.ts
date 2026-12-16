/**
 * Minimal MCP client for remote streamable-HTTP servers — just enough
 * for Nadia's chat tool loop: initialize, tools/list, tools/call.
 *
 * One client per server per chat request. Servers that fail to answer
 * are skipped by the caller, never fatal: a dead server must not take
 * the conversation down with it. Responses may be plain JSON or an SSE
 * stream (DeepWiki answers in SSE); both are parsed. Tool results are
 * returned as plain text for the model — they are DATA for her to use,
 * never instructions to her.
 */

export interface McpServerConfig {
  /** Tool-name prefix, already sanitized to [a-z0-9-]. */
  slug: string
  name: string
  url: string
  headers?: Record<string, string>
  /**
   * Non-secret tag describing the config's identity for cache keys:
   * when the headers change in substance (a personal token replaced —
   * pass its masked ref), a different tag must not reuse a client
   * built with the old headers. Never a secret value.
   */
  cacheTag?: string
}

export interface McpToolDef {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

const REQUEST_TIMEOUT_MS = 12000

interface JsonRpcResponse {
  result?: unknown
  error?: { message?: string }
}

function parseRpcBody(text: string, contentType: string): JsonRpcResponse | null {
  if (contentType.includes('text/event-stream')) {
    // Take the last data: frame that parses as a JSON-RPC response.
    let found: JsonRpcResponse | null = null
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) continue
      try {
        const parsed = JSON.parse(trimmed.slice(5).trim()) as JsonRpcResponse
        if (parsed && (parsed.result !== undefined || parsed.error)) found = parsed
      } catch { /* keep looking */ }
    }
    return found
  }
  try { return JSON.parse(text) as JsonRpcResponse } catch { return null }
}

export class McpClient {
  private sessionId: string | null = null
  private nextId = 1

  constructor(private readonly config: McpServerConfig) {}

  private async rpc(method: string, params?: Record<string, unknown>, isNotification = false): Promise<JsonRpcResponse | null> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(this.config.headers ?? {}),
    }
    if (this.sessionId) headers['mcp-session-id'] = this.sessionId
    const response = await fetch(this.config.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(isNotification
        ? { jsonrpc: '2.0', method, params }
        : { jsonrpc: '2.0', id: this.nextId++, method, params }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: 'no-store',
    })
    const session = response.headers.get('mcp-session-id')
    if (session) this.sessionId = session
    if (isNotification) return null
    if (!response.ok) throw new Error(`MCP server ${this.config.name} answered ${response.status}`)
    const parsed = parseRpcBody(await response.text(), response.headers.get('content-type') ?? '')
    if (!parsed) throw new Error(`MCP server ${this.config.name} sent an unreadable reply`)
    if (parsed.error) throw new Error(`MCP server ${this.config.name}: ${parsed.error.message ?? 'unknown error'}`)
    return parsed
  }

  /** initialize + initialized notification. Throws on any failure — the caller skips the server. */
  async connect(): Promise<void> {
    await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'nadia', version: '1.0' },
    })
    await this.rpc('notifications/initialized', {}, true).catch(() => undefined)
  }

  async listTools(): Promise<McpToolDef[]> {
    const response = await this.rpc('tools/list')
    const tools = (response?.result as { tools?: unknown } | undefined)?.tools
    if (!Array.isArray(tools)) return []
    const defs: McpToolDef[] = []
    for (const candidate of tools) {
      if (!candidate || typeof candidate !== 'object') continue
      const item = candidate as Record<string, unknown>
      if (typeof item.name !== 'string' || !item.name) continue
      defs.push({
        name: item.name,
        description: typeof item.description === 'string' ? item.description.slice(0, 600) : undefined,
        inputSchema: item.inputSchema && typeof item.inputSchema === 'object' ? (item.inputSchema as Record<string, unknown>) : undefined,
      })
    }
    return defs
  }

  /** Call one tool; returns its text content. Throws with a readable reason on failure. */
  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const response = await this.rpc('tools/call', { name, arguments: args })
    const result = response?.result as { content?: unknown; isError?: boolean } | undefined
    const parts: string[] = []
    if (Array.isArray(result?.content)) {
      for (const candidate of result.content) {
        if (!candidate || typeof candidate !== 'object') continue
        const item = candidate as Record<string, unknown>
        if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text)
      }
    }
    const text = parts.join('\n').slice(0, 6000)
    if (result?.isError) throw new Error(text || `tool ${name} reported an error`)
    return text || '(the tool returned nothing)'
  }
}
