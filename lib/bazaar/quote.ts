// Lightweight x402 v2 quote & discovery builder.
// Depends only on static config so unpaid GET/POST 402 responses never load
// heavy facilitator SDKs or relay clients.

import {
  BAZAAR_ASSET,
  BAZAAR_DESCRIPTIONS,
  BAZAAR_NETWORK,
  BAZAAR_PAY_TO,
  BAZAAR_PRICES,
  BAZAAR_SCHEME,
  X402_VERSION,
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
      ? { url: 'https://books.toscrape.com' }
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
