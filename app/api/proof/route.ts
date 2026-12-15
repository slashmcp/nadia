import { NextResponse } from 'next/server'
import { McpClient, type McpServerConfig } from '@/lib/mcp'
import { relayConfig } from '@/lib/bazaar/config'

export const runtime = 'nodejs'
export const maxDuration = 60

// The proof panel's server half. Everything returned here is fetched
// live at request time: a real tool call against a public external MCP
// server, and the Bazaar sale record read back from the relay ledger —
// the same data path the /bazaar storefront renders. The only constants
// are which public demo to run and which settled sale to look up.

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
