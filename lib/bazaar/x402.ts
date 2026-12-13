// x402 v2 protocol handling: the 402 challenge, strict local validation of
// the buyer's payment payload, and fail-closed facilitator verify/settle.
//
// Fail-closed means exactly that: a check passes only on an explicit
// positive answer (isValid === true, success === true, a well-formed
// txHash). A malformed, empty, or unexpected facilitator reply is a NO.

import { generateJwt } from '@coinbase/cdp-sdk/auth'
import {
  BAZAAR_ASSET,
  BAZAAR_DESCRIPTIONS,
  BAZAAR_NETWORK,
  BAZAAR_PAY_TO,
  BAZAAR_PRICES,
  BAZAAR_SCHEME,
  FACILITATOR_BASE,
  X402_VERSION,
  cdpConfig,
  publicAppUrl,
  type BazaarEndpoint,
} from './config'

export interface PaymentRequirements {
  scheme: typeof BAZAAR_SCHEME
  network: typeof BAZAAR_NETWORK
  amount: string
  asset: string
  payTo: string
  maxTimeoutSeconds: number
  extra: { name: string; version: string }
}

export function paymentRequirements(endpoint: BazaarEndpoint): PaymentRequirements {
  return {
    scheme: BAZAAR_SCHEME,
    network: BAZAAR_NETWORK,
    amount: BAZAAR_PRICES[endpoint].amountAtomic,
    asset: BAZAAR_ASSET,
    payTo: BAZAAR_PAY_TO,
    maxTimeoutSeconds: 300,
    extra: { name: 'USD Coin', version: '2' },
  }
}

/** The full 402 body, including the Bazaar discovery extension so a settled
 *  call re-registers the resource in the catalog under this URL. */
export function build402(endpoint: BazaarEndpoint) {
  const meta = BAZAAR_DESCRIPTIONS[endpoint]
  const resourceUrl = `${publicAppUrl()}/api/bazaar/${endpoint}`
  const exampleBody =
    endpoint === 'read'
      ? { url: 'https://books.toscrape.com', question: 'What is the page title?' }
      : { url: 'https://books.toscrape.com', question: 'Is this a bookstore?' }
  return {
    x402Version: X402_VERSION,
    error: 'Payment required',
    resource: {
      url: resourceUrl,
      description: meta.description,
      mimeType: 'application/json',
      serviceName: meta.serviceName,
    },
    accepts: [paymentRequirements(endpoint)],
    extensions: {
      bazaar: {
        info: {
          input: { type: 'http', method: 'POST', bodyType: 'json', body: exampleBody },
          output: { type: 'json', example: { ok: true, url: 'https://books.toscrape.com', content: '...' } },
        },
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: {
            input: {
              type: 'object',
              properties: {
                type: { type: 'string', const: 'http' },
                method: { type: 'string', enum: ['POST', 'PUT', 'PATCH'] },
                bodyType: { type: 'string', enum: ['json', 'form-data', 'text'] },
                body: {
                  type: 'object',
                  properties: { url: { type: 'string' }, question: { type: 'string' } },
                  required: endpoint === 'read' ? ['url'] : ['url', 'question'],
                },
              },
              required: ['type', 'method', 'bodyType', 'body'],
              additionalProperties: false,
            },
            output: {
              type: 'object',
              properties: { type: { type: 'string' }, example: { type: 'object' } },
              required: ['type'],
            },
          },
          required: ['input'],
        },
      },
    },
  }
}

export interface DecodedPayment {
  raw: Record<string, unknown>
  from: string
  to: string
  value: string
  nonce: string
  proofKey: string
}

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/
const NONCE_RE = /^0x[0-9a-fA-F]{64}$/

/** Decode and strictly validate a PAYMENT-SIGNATURE header against the
 *  server constants. Returns null on anything unexpected — no fallbacks,
 *  no raw-header hashing. */
export function decodePayment(header: string, endpoint: BazaarEndpoint): DecodedPayment | null {
  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(Buffer.from(header, 'base64').toString('utf8'))
  } catch {
    return null
  }
  if (!obj || typeof obj !== 'object') return null
  if (obj.x402Version !== X402_VERSION) return null
  const accepted = obj.accepted as Record<string, unknown> | undefined
  const req = paymentRequirements(endpoint)
  if (
    !accepted ||
    accepted.scheme !== req.scheme ||
    accepted.network !== req.network ||
    accepted.asset !== req.asset ||
    accepted.payTo !== req.payTo ||
    String(accepted.amount) !== req.amount
  ) {
    return null
  }
  const payload = obj.payload as Record<string, unknown> | undefined
  const auth = payload?.authorization as Record<string, unknown> | undefined
  if (!auth) return null
  const from = String(auth.from || '')
  const to = String(auth.to || '')
  const value = String(auth.value || '')
  const nonce = String(auth.nonce || '')
  const validBefore = Number(auth.validBefore || 0)
  if (!ADDR_RE.test(from) || !ADDR_RE.test(to) || !NONCE_RE.test(nonce)) return null
  if (to.toLowerCase() !== BAZAAR_PAY_TO.toLowerCase()) return null
  if (value !== req.amount) return null
  if (!Number.isFinite(validBefore) || validBefore <= Math.floor(Date.now() / 1000)) return null
  return {
    raw: obj,
    from: from.toLowerCase(),
    to: to.toLowerCase(),
    value,
    nonce: nonce.toLowerCase(),
    proofKey: `${BAZAAR_NETWORK}:${from.toLowerCase()}:${nonce.toLowerCase()}`,
  }
}

async function facilitatorCall(
  path: 'verify' | 'settle',
  payment: DecodedPayment,
  endpoint: BazaarEndpoint,
): Promise<Record<string, unknown> | null> {
  const cdp = cdpConfig()
  if (!cdp) return null
  const jwt = await generateJwt({
    apiKeyId: cdp.keyId,
    apiKeySecret: cdp.keySecret,
    requestMethod: 'POST',
    requestHost: 'api.cdp.coinbase.com',
    requestPath: `/platform/v2/x402/${path}`,
    expiresIn: 120,
  })
  const res = await fetch(`${FACILITATOR_BASE}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt}` },
    body: JSON.stringify({
      x402Version: X402_VERSION,
      paymentPayload: payment.raw,
      paymentRequirements: paymentRequirements(endpoint),
    }),
    signal: AbortSignal.timeout(20000),
    cache: 'no-store',
  })
  if (!res.ok) return null
  try {
    const json = (await res.json()) as Record<string, unknown>
    return json && typeof json === 'object' ? json : null
  } catch {
    return null
  }
}

/** True only on an explicit isValid === true from the facilitator. */
export async function facilitatorVerify(payment: DecodedPayment, endpoint: BazaarEndpoint): Promise<boolean> {
  const json = await facilitatorCall('verify', payment, endpoint).catch(() => null)
  return json?.isValid === true
}

const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/

/** The settlement txHash only on an explicit success === true plus a
 *  well-formed hash. Anything else is a failed settlement. */
export async function facilitatorSettle(
  payment: DecodedPayment,
  endpoint: BazaarEndpoint,
): Promise<{ txHash: string } | null> {
  const json = await facilitatorCall('settle', payment, endpoint).catch(() => null)
  if (!json || json.success !== true) return null
  const txHash = String(json.transaction || json.txHash || '')
  if (!TX_HASH_RE.test(txHash)) return null
  return { txHash: txHash.toLowerCase() }
}

export function paymentResponseHeader(txHash: string): string {
  return Buffer.from(
    JSON.stringify({ success: true, transaction: txHash, network: BAZAAR_NETWORK, payer: '' }),
    'utf8',
  ).toString('base64')
}
