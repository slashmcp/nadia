// The shared Bazaar POST pipeline for /api/bazaar/read and /verdict.
//
// Money order (the Dec 12, 2026 reviews, applied):
//   decode + local validation -> facilitator VERIFY (fail-closed)
//   -> relay CLAIM (binds proof to endpoint/url/question, pre-validates)
//   -> relay FULFILL (jailed browser; failure = no charge)
//   -> facilitator SETTLE (fail-closed; failure = deliverable withheld,
//      order stays fulfilled so a retry with a fresh authorization can
//      settle and collect the cached result)
//   -> relay COMMIT (txHash + receipt) -> 200 with PAYMENT-RESPONSE.
//
// A retry with an already-settled proofKey returns the cached deliverable
// immediately: the buyer already paid for exactly this.

import { NextResponse } from 'next/server'
import { BAZAAR_PRICES, cdpConfig, relayConfig, type BazaarEndpoint } from './config'
import { build402 } from './quote'
import type { RelayOrder } from './relay'

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'Accept, Content-Type, PAYMENT-SIGNATURE, X-PAYMENT',
  'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE',
}

export function bazaarOptions(): NextResponse {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS })
}

function json(status: number, body: Record<string, unknown>, extraHeaders: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...CORS_HEADERS, ...extraHeaders } })
}

/** GET price tag: the same discovery document the 402 carries, served
 *  free so a browser or crawler knocking with GET gets something to
 *  read. Never returns an actual read/verdict result. */
export function bazaarInfo(endpoint: BazaarEndpoint): NextResponse {
  const discovery: Record<string, unknown> = { ...(build402(endpoint) as unknown as Record<string, unknown>) }
  delete discovery.error
  return json(200, {
    ok: true,
    method: 'POST',
    priceUsdc: BAZAAR_PRICES[endpoint].amountUsdc,
    ...discovery,
  })
}

function paymentRequired(endpoint: BazaarEndpoint): NextResponse {
  const body = build402(endpoint)
  return json(402, body as unknown as Record<string, unknown>, {
    'payment-required': Buffer.from(JSON.stringify(body), 'utf8').toString('base64'),
  })
}

// Light per-IP limiter for unverified traffic, keyed on the platform's
// trusted client-IP header (never the unverified authorization.from).
const hits = new Map<string, { count: number; resetAt: number }>()
function rateLimited(req: Request): boolean {
  const ip = req.headers.get('x-vercel-forwarded-for') || req.headers.get('x-real-ip') || 'unknown'
  const now = Date.now()
  const entry = hits.get(ip)
  if (!entry || entry.resetAt <= now) {
    hits.set(ip, { count: 1, resetAt: now + 60000 })
    return false
  }
  entry.count += 1
  return entry.count > 30
}

function deliver(order: RelayOrder, paymentResponseHeader: (txHash: string) => string): NextResponse {
  const receipt = order.receipt as { txHash?: string } | null
  const headers: Record<string, string> = {}
  if (receipt?.txHash) headers['payment-response'] = paymentResponseHeader(receipt.txHash)
  return json(200, { ...(order.response || {}), receipt: order.receipt }, headers)
}

export async function handleBazaar(req: Request, endpoint: BazaarEndpoint): Promise<NextResponse> {
  if (!relayConfig()) return json(503, { ok: false, code: 'BAZAAR_NOT_CONFIGURED' })
  if (rateLimited(req)) return json(429, { ok: false, code: 'RATE_LIMITED' })

  const paymentHeader = req.headers.get('payment-signature') || req.headers.get('x-payment')
  if (!paymentHeader) return paymentRequired(endpoint)

  let body: Record<string, unknown>
  try {
    const text = await req.text()
    if (text.length > 65536) return json(413, { ok: false, code: 'BODY_TOO_LARGE' })
    body = JSON.parse(text || '{}') as Record<string, unknown>
  } catch {
    return json(400, { ok: false, code: 'BAD_JSON' })
  }
  const url = typeof body.url === 'string' ? body.url : ''
  const question = typeof body.question === 'string' ? body.question : null
  if (!url) return json(400, { ok: false, code: 'URL_REQUIRED' })
  if (endpoint === 'verdict' && !question?.trim()) return json(400, { ok: false, code: 'QUESTION_REQUIRED' })

  const [{ decodePayment, facilitatorSettle, facilitatorVerify, paymentResponseHeader }, { relayClaim, relayCommit, relayFulfill }] =
    await Promise.all([import('./x402'), import('./relay')])

  const payment = decodePayment(paymentHeader, endpoint)
  if (!payment) return json(402, { ok: false, code: 'PAYMENT_INVALID' })
  if (!cdpConfig()) return json(503, { ok: false, code: 'FACILITATOR_NOT_CONFIGURED' })

  // Idempotent recovery first: if this exact proof already settled, the
  // buyer is retrying after a lost response — hand back the deliverable.
  const pre = await relayClaim({ proofKey: payment.proofKey, endpoint, buyer: payment.from, url, question })
  if (pre.ok && pre.order.status === 'settled' && pre.order.response) return deliver(pre.order, paymentResponseHeader)

  // Verify before anything is claimed or fulfilled.
  const verified = await facilitatorVerify(payment, endpoint)
  if (!verified) return json(402, { ok: false, code: 'PAYMENT_INVALID' })

  if (!pre.ok) {
    // Relay rejected the claim (bad URL, SSRF, binding mismatch, ...).
    // No money has moved: settle has not run.
    return json(pre.status === 409 ? 409 : 400, { ok: false, code: pre.code })
  }
  let order = pre.order
  if (order.status === 'claimed' || order.status === 'failed') {
    const ful = await relayFulfill(payment.proofKey)
    if (!ful.ok) return json(502, { ok: false, code: 'FULFILLMENT_FAILED', orderId: payment.proofKey })
    order = ful.order
  }
  if (order.status !== 'fulfilled' || !order.response) {
    return json(502, { ok: false, code: 'FULFILLMENT_FAILED', orderId: payment.proofKey })
  }

  const settled = await facilitatorSettle(payment, endpoint)
  if (!settled) {
    // The deliverable exists but is withheld; the order stays fulfilled
    // so a retry with a fresh authorization settles and collects it.
    return json(502, { ok: false, code: 'SETTLEMENT_FAILED', orderId: payment.proofKey })
  }
  const commit = await relayCommit(payment.proofKey, settled.txHash)
  if (!commit.ok) return json(502, { ok: false, code: commit.code, orderId: payment.proofKey })
  return deliver(commit.order, paymentResponseHeader)
}
