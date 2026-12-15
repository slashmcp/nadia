'use client'

import { useEffect, useState } from 'react'

// Live proof, on the first screen, for anyone — no sign-in, no keys, no
// wallet. Both blocks fetch the real thing at click time: an actual tool
// call against a public MCP server Nadia does not run, and the actual
// 402 challenge her paid Bazaar endpoint answers with. The settled-sale
// line is read back from the same relay ledger the /bazaar storefront
// renders. Nothing here is a screenshot or a canned answer.

interface McpProof {
  server: { name: string; url: string }
  toolsOffered: string[]
  tool: string
  args: { repoName: string; question: string }
  result: string
  ms: number
}

interface X402Challenge {
  status: number
  serviceName: string
  priceUsdc: string
  network: string
  payTo: string
  assetName: string
}

interface SaleReceipt {
  receiptId: string
  amountUsdc: number
  txHash: string
  settledAt: string
  url: string
  basescanUrl: string
}

type RunState<T> = { state: 'idle' | 'running' | 'done' | 'error'; data?: T; error?: string }

const IDLE: RunState<never> = { state: 'idle' }

function shortAddress(address: string): string {
  return address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address
}

export function ProofPanel() {
  const [mcp, setMcp] = useState<RunState<McpProof>>(IDLE)
  const [x402, setX402] = useState<RunState<X402Challenge>>(IDLE)
  const [sale, setSale] = useState<SaleReceipt | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch('/api/proof', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'receipt' }),
        })
        const json = (await res.json()) as { ok?: boolean; receipt?: SaleReceipt }
        if (!cancelled && res.ok && json.ok && json.receipt) setSale(json.receipt)
      } catch { /* the sale line simply stays hidden; the proofs still work */ }
    })()
    return () => { cancelled = true }
  }, [])

  async function runMcpProof() {
    setMcp({ state: 'running' })
    try {
      const res = await fetch('/api/proof', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'mcp' }),
      })
      const json = (await res.json()) as Partial<McpProof> & { ok?: boolean; error?: string }
      if (!res.ok || !json.ok || !json.result || !json.server || !json.tool) {
        throw new Error(json.error ?? 'The tool call did not come back.')
      }
      setMcp({ state: 'done', data: json as McpProof })
    } catch (error) {
      setMcp({ state: 'error', error: error instanceof Error ? error.message : 'The tool call did not come back.' })
    }
  }

  async function runX402Inspect() {
    setX402({ state: 'running' })
    try {
      // The unpaid ask itself: a plain POST with no payment header. The
      // endpoint answers 402 with the exact terms — that answer IS the
      // proof, fetched live from the production endpoint.
      const res = await fetch('/api/bazaar/read', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: 'https://books.toscrape.com', question: 'What is the page title?' }),
      })
      const json = (await res.json()) as {
        resource?: { serviceName?: string }
        accepts?: Array<{ amount?: string; network?: string; payTo?: string; extra?: { name?: string } }>
      }
      const accept = json.accepts?.[0]
      if (res.status !== 402 || !accept?.amount || !accept.network || !accept.payTo) {
        throw new Error(`Expected a 402 challenge and got HTTP ${res.status}.`)
      }
      setX402({
        state: 'done',
        data: {
          status: res.status,
          serviceName: json.resource?.serviceName ?? 'Bazaar read',
          priceUsdc: (Number(accept.amount) / 1_000_000).toFixed(3),
          network: accept.network,
          payTo: accept.payTo,
          assetName: accept.extra?.name ?? 'USDC',
        },
      })
    } catch (error) {
      setX402({ state: 'error', error: error instanceof Error ? error.message : 'The inspection did not come back.' })
    }
  }

  return (
    <section className="proof-panel" aria-label="Live proof — try it without signing up">
      <h2 className="proof-title">Live proof — no sign-up, no keys</h2>

      <div className="proof-block">
        <div className="proof-block-head">
          <span className="proof-block-name">External tools, over MCP</span>
          <button type="button" className="proof-run" disabled={mcp.state === 'running'} onClick={() => void runMcpProof()}>
            {mcp.state === 'running' ? 'Calling…' : 'Run a live MCP tool call'}
          </button>
        </div>
        <p className="proof-note">
          Nadia connects to DeepWiki — a public MCP server she doesn&rsquo;t run — and calls one of its tools, right now.
        </p>
        {mcp.state === 'done' && mcp.data && (
          <div className="proof-result">
            <p className="proof-trace">
              {`server  ${mcp.data.server.name} · ${mcp.data.server.url}\n`}
              {`tools   ${mcp.data.toolsOffered.join(', ')}\n`}
              {`called  ${mcp.data.tool}(repoName="${mcp.data.args.repoName}", question="${mcp.data.args.question}") · ${(mcp.data.ms / 1000).toFixed(1)}s`}
            </p>
            <p className="proof-answer">{mcp.data.result}</p>
          </div>
        )}
        {mcp.state === 'error' && <p className="proof-error">{mcp.error}</p>}
      </div>

      <div className="proof-block">
        <div className="proof-block-head">
          <span className="proof-block-name">A paid API anyone can inspect</span>
          <button type="button" className="proof-run" disabled={x402.state === 'running'} onClick={() => void runX402Inspect()}>
            {x402.state === 'running' ? 'Asking…' : 'Inspect the paid API (x402)'}
          </button>
        </div>
        <p className="proof-note">
          Her Bazaar endpoint sells page reads per call over plain HTTP. Ask without paying and it answers with the
          exact terms — settlement is machine-to-machine, in USDC on Base. No account, no API key.
        </p>
        {x402.state === 'done' && x402.data && (
          <div className="proof-result">
            <p className="proof-trace">
              {`HTTP ${x402.data.status} Payment Required\n`}
              {`service  ${x402.data.serviceName}\n`}
              {`price    ${x402.data.priceUsdc} ${x402.data.assetName} · network Base (${x402.data.network})\n`}
              {`payTo    `}
              <span title={x402.data.payTo}>{shortAddress(x402.data.payTo)}</span>
            </p>
          </div>
        )}
        {x402.state === 'error' && <p className="proof-error">{x402.error}</p>}
        {sale && (
          <p className="proof-sale">
            One real sale has already settled — {sale.tool === 'bazaar_verdict' ? 'a verdict' : 'a read'} of{' '}
            <span className="proof-mono">{sale.url}</span>, ${sale.amountUsdc.toFixed(3)} USDC,{' '}
            {new Date(sale.settledAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.
            Receipt <span className="proof-mono">{sale.receiptId}</span> —{' '}
            <a href={sale.basescanUrl} target="_blank" rel="noreferrer">
              verify the settlement on BaseScan
            </a>
          </p>
        )}
      </div>
    </section>
  )
}
