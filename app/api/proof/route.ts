import { NextResponse } from 'next/server'
import { McpClient, type McpServerConfig } from '@/lib/mcp'
import { relayConfig } from '@/lib/bazaar/config'

export const runtime = 'nodejs'
export const maxDuration = 60

// The conversational proofs' server half. Everything returned here is
// fetched live at request time: a real tool call against a public
// external MCP server, the Bazaar endpoint's live 402 challenge, and
// the Bazaar sale record read back from the relay ledger — the same
// data path the /bazaar storefront renders. The only constants are
// which public demo to run and which settled sale to look up.

// DeepWiki is built into Nadia's chat tool loop with this exact config
// (see app/api/chat/route.ts) — public, no key, so the proof runs for
// anonymous visitors with nothing configured.
const DEEPWIKI: McpServerConfig = { slug: 'deepwiki', name: 'DeepWiki', url: 'https://mcp.deepwiki.com/mcp' }
const DEMO_TOOL = 'ask_wiki_question'
const DEMO_ARGS = { repoName: 'facebook/react', question: 'In one or two sentences, what is React?' }

// The first real Bazaar sale (Dec 12, 2026): one paid read, settled
// exactly once, and its replay returned the cached deliverable with no
// second settlement. The panel looks this receipt up in the live ledger
// and displays what the ledger says — amount, time, settlement tx.
const SHOWCASE_RECEIPT_ID = 'rcpt_04205aaa-efd1-495e-9aa6-0b9ec60e0e2b'

interface Receipt {
  receiptId: string
  tool: string
  amountUsdc: number
  txHash: string
  settledAt: string
  url: string
}

async function runMcpProof() {
  const started = Date.now()
  const client = new McpClient(DEEPWIKI)
  await client.connect()
  const tools = await client.listTools()
  const offered = tools.map((tool) => tool.name)
  if (!offered.includes(DEMO_TOOL)) throw new Error(`DeepWiki did not offer ${DEMO_TOOL}`)
  const result = await client.callTool(DEMO_TOOL, DEMO_ARGS)
  return {
    server: { name: DEEPWIKI.name, url: DEEPWIKI.url },
    toolsOffered: offered,
    tool: DEMO_TOOL,
    args: DEMO_ARGS,
    result,
    ms: Date.now() - started,
  }
}

interface BazaarChallenge {
  status: number
  serviceName: string
  priceUsdc: string
  network: string
  payTo: string
  assetName: string
}

/**
 * The unpaid ask, made server-side: POST to Nadia's own Bazaar read
 * endpoint with no payment header and capture the 402 challenge it
 * answers with. The terms come from that live response — never from
 * constants here — so what Nadia quotes in chat is what the endpoint
 * is actually demanding right now.
 */
async function loadX402Challenge(request: Request): Promise<BazaarChallenge> {
  const res = await fetch(new URL('/api/bazaar/read', request.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: 'https://books.toscrape.com', question: 'What is the page title?' }),
    cache: 'no-store',
  })
  const json = (await res.json().catch(() => null)) as {
    resource?: { serviceName?: string }
    accepts?: Array<{ amount?: string; network?: string; payTo?: string; extra?: { name?: string } }>
  } | null
  const accept = json?.accepts?.[0]
  if (res.status !== 402 || !accept?.amount || !accept.network || !accept.payTo) {
    throw new Error(`Expected a 402 challenge and got HTTP ${res.status}.`)
  }
  return {
    status: res.status,
    serviceName: json?.resource?.serviceName ?? 'Bazaar read',
    priceUsdc: (Number(accept.amount) / 1_000_000).toFixed(3),
    network: accept.network,
    payTo: accept.payTo,
    assetName: accept.extra?.name ?? 'USDC',
  }
}

async function loadShowcaseReceipt(): Promise<Receipt | null> {
  const cfg = relayConfig()
  if (!cfg) return null
  const res = await fetch(`${cfg.url}/receipts?limit=50`, {
    headers: { 'x-bazaar-relay-token': cfg.token },
    cache: 'no-store',
  })
  if (!res.ok) return null
  const json = (await res.json()) as { receipts?: Receipt[] }
  if (!Array.isArray(json.receipts)) return null
  return json.receipts.find((receipt) => receipt.receiptId === SHOWCASE_RECEIPT_ID) ?? null
}

export async function POST(request: Request) {
  let action: unknown
  try {
    action = ((await request.json()) as { action?: unknown } | null)?.action
  } catch { /* no body — falls through to the 400 below */ }
  try {
    if (action === 'mcp') {
      const proof = await runMcpProof()
      return NextResponse.json({ ok: true, ...proof })
    }
    if (action === 'challenge') {
      const challenge = await loadX402Challenge(request)
      return NextResponse.json({ ok: true, challenge })
    }
    if (action === 'receipt') {
      const receipt = await loadShowcaseReceipt()
      if (!receipt) {
        return NextResponse.json({ ok: false, error: 'That sale record is not in the ledger right now.' }, { status: 404 })
      }
      return NextResponse.json({
        ok: true,
        receipt: { ...receipt, basescanUrl: `https://basescan.org/tx/${receipt.txHash}` },
      })
    }
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : 'The proof check failed.' },
      { status: 502 },
    )
  }
  return NextResponse.json({ ok: false, error: 'Unknown proof action.' }, { status: 400 })
}
