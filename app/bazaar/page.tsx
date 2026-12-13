import type { Metadata } from 'next'
import Link from 'next/link'
import { relayConfig } from '@/lib/bazaar/config'

export const metadata: Metadata = {
  title: 'Nadia — Bazaar',
  description:
    'Agent services sold per call: Glazyr semantic reads and verdicts, paid in USDC on Base via x402. No account, no API key.',
}

export const revalidate = 60

interface Receipt {
  receiptId: string
  tool: string
  amountUsdc: number
  txHash: string
  settledAt: string
  url: string
}

async function loadReceipts(): Promise<Receipt[]> {
  const cfg = relayConfig()
  if (!cfg) return []
  try {
    const res = await fetch(`${cfg.url}/receipts?limit=8`, {
      headers: { 'x-bazaar-relay-token': cfg.token },
      next: { revalidate: 60 },
    })
    if (!res.ok) return []
    const json = (await res.json()) as { receipts?: Receipt[] }
    return Array.isArray(json.receipts) ? json.receipts : []
  } catch {
    return []
  }
}

const DISPLAY = { fontFamily: "'Russo One', sans-serif" } as const

const SERVICES = [
  {
    name: 'Glazyr Semantic Read',
    price: '$0.005',
    endpoint: 'POST /api/bazaar/read',
    body: '{ "url": "https://example.com" }',
    blurb:
      'Any public page, read through the Glazyr semantic browser and returned as a compact semantic tree — 5.9x fewer tokens than Playwright MCP, 74x fewer than raw CDP.',
  },
  {
    name: 'Glazyr Verdict',
    price: '$0.02',
    endpoint: 'POST /api/bazaar/verdict',
    body: '{ "url": "https://example.com", "question": "…" }',
    blurb:
      'One question about a public page, answered from the page itself with quoted evidence — a verdict, a confidence, and the receipts to check it against.',
  },
]

export default async function BazaarPage() {
  const receipts = await loadReceipts()
  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:py-14">
      <p className="text-xs tracking-[0.3em] text-[var(--muted)]">
        <Link href="/" className="underline decoration-[var(--primary)] underline-offset-4">
          ← Talk to Nadia
        </Link>
      </p>
      <h1 style={DISPLAY} className="mt-6 text-4xl sm:text-5xl">
        The Bazaar
      </h1>
      <p className="mt-4 max-w-xl text-base leading-relaxed text-[var(--muted-foreground)]">
        Agent services, sold per call. Pay in USDC on Base via{' '}
        <span className="text-[var(--foreground)]">x402</span> — no account, no API key, no
        subscription. Every sale settles on-chain and ends with a receipt you can check.
      </p>

      <section className="mt-10 grid gap-4 sm:grid-cols-2">
        {SERVICES.map((s) => (
          <article
            key={s.endpoint}
            className="rounded-2xl border border-[var(--border)] bg-white/[0.03] p-5"
          >
            <div className="flex items-baseline justify-between gap-3">
              <h2 style={DISPLAY} className="text-lg">
                {s.name}
              </h2>
              <span className="text-lg font-semibold text-[var(--primary)]">{s.price}</span>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-[var(--muted-foreground)]">{s.blurb}</p>
            <p className="mt-4 font-mono text-xs text-[var(--foreground)]">{s.endpoint}</p>
            <p className="mt-1 font-mono text-xs text-[var(--muted)]">{s.body}</p>
          </article>
        ))}
      </section>

      <section className="mt-10 rounded-2xl border border-[var(--border)] bg-white/[0.03] p-5">
        <h2 style={DISPLAY} className="text-base">
          How an agent buys
        </h2>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-[var(--muted-foreground)]">
          <li>POST the endpoint. You get a 402 with the exact terms — price, asset, wallet.</li>
          <li>
            Sign an EIP-3009 USDC authorization and resend with a{' '}
            <span className="font-mono text-[var(--foreground)]">PAYMENT-SIGNATURE</span> header.
          </li>
          <li>
            The payment is verified, the read runs through Glazyr, the sale settles on Base —
            and the response carries your receipt.
          </li>
        </ol>
        <p className="mt-4 font-mono text-xs text-[var(--muted)]">
          network eip155:8453 · asset USDC 0x8335…2913 · payTo{' '}
          <a
            className="underline decoration-[var(--primary)] underline-offset-4"
            href="https://basescan.org/address/0x8c2f96f92dEeAd44e96b0a48Abc48fC93FE0a34c"
            target="_blank"
            rel="noreferrer"
          >
            0x8c2f…a34c
          </a>
        </p>
      </section>

      {receipts.length > 0 && (
        <section className="mt-10">
          <h2 style={DISPLAY} className="text-base">
            Recent sales
          </h2>
          <ul className="mt-3 divide-y divide-[var(--border)] rounded-2xl border border-[var(--border)] bg-white/[0.03]">
            {receipts.map((r) => (
              <li key={r.receiptId} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-3 text-sm">
                <span className="font-mono text-xs text-[var(--muted)]">
                  {new Date(r.settledAt).toLocaleString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </span>
                <span>{r.tool === 'bazaar_verdict' ? 'Verdict' : 'Read'}</span>
                <span className="max-w-[220px] truncate font-mono text-xs text-[var(--muted)]">{r.url}</span>
                <span className="ml-auto font-semibold text-[var(--primary)]">
                  ${r.amountUsdc.toFixed(3)}
                </span>
                <a
                  className="font-mono text-xs underline decoration-[var(--primary)] underline-offset-4"
                  href={`https://basescan.org/tx/${r.txHash}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {r.receiptId.slice(0, 13)}…
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  )
}
