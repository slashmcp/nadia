// Client for the Helsinki Bazaar relay v2 (claim / fulfill / commit).
// The relay owns the ledger, prices by endpoint, and fulfills through
// the jailed browser. All calls are token-gated and fail closed.

import { relayConfig, type BazaarEndpoint } from './config'

export interface RelayOrder {
  proofKey: string
  endpoint: BazaarEndpoint
  tool: string
  buyer: string
  url: string
  amountUsdc: number
  status: 'claimed' | 'fulfilling' | 'fulfilled' | 'failed' | 'settled'
  response: Record<string, unknown> | null
  receipt: Record<string, unknown> | null
  createdAt: string
  settledAt: string | null
}

type RelayResult =
  | { ok: true; order: RelayOrder }
  | { ok: false; status: number; code: string }

async function relayPost(path: string, body: Record<string, unknown>, timeoutMs: number): Promise<RelayResult> {
  const cfg = relayConfig()
  if (!cfg) return { ok: false, status: 503, code: 'BAZAAR_NOT_CONFIGURED' }
  try {
    const res = await fetch(`${cfg.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-bazaar-relay-token': cfg.token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    })
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; code?: string; order?: RelayOrder }
    if (res.ok && json.ok && json.order) return { ok: true, order: json.order }
    return { ok: false, status: res.status, code: json.code || 'RELAY_ERROR' }
  } catch {
    return { ok: false, status: 503, code: 'RELAY_UNREACHABLE' }
  }
}

export function relayClaim(args: {
  proofKey: string
  endpoint: BazaarEndpoint
  buyer: string
  url: string
  question?: string | null
}): Promise<RelayResult> {
  return relayPost('/orders/claim', { ...args, question: args.question ?? undefined }, 12000)
}

export function relayFulfill(proofKey: string): Promise<RelayResult> {
  return relayPost('/orders/fulfill', { proofKey }, 50000)
}

export function relayCommit(proofKey: string, txHash: string): Promise<RelayResult> {
  return relayPost('/orders/commit', { proofKey, txHash }, 12000)
}
