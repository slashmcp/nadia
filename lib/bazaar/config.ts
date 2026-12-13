// Bazaar (x402) shared configuration — server constants only.
// Prices, wallet, and asset are NEVER taken from the request.

export const BAZAAR_NETWORK = 'eip155:8453' as const
export const BAZAAR_ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' // USDC on Base
export const BAZAAR_PAY_TO = '0x8c2f96f92dEeAd44e96b0a48Abc48fC93FE0a34c'
export const BAZAAR_SCHEME = 'exact' as const
export const X402_VERSION = 2 as const

export type BazaarEndpoint = 'read' | 'verdict'

export const BAZAAR_PRICES: Record<BazaarEndpoint, { amountAtomic: string; amountUsdc: number }> = {
  read: { amountAtomic: '5000', amountUsdc: 0.005 },
  verdict: { amountAtomic: '20000', amountUsdc: 0.02 },
}

// CHARTER.md fence: the words 'Litsyr' and 'Mieruka' must never appear in
// anything a buyer or the Bazaar catalog can see.
export const BAZAAR_DESCRIPTIONS: Record<BazaarEndpoint, { serviceName: string; description: string }> = {
  read: {
    serviceName: 'Glazyr Semantic Read — by Nadia',
    description:
      'Glazyr semantic webpage reader — any public page returned as a compact semantic tree for agents: 5.9x fewer tokens than Playwright MCP, 74x fewer than raw CDP. Sold per read by Nadia on Base.',
  },
  verdict: {
    serviceName: 'Glazyr Verdict — by Nadia',
    description:
      'Glazyr verdict — one question about a public page, answered from the page itself with quoted evidence, read through the Glazyr semantic browser. Sold per verdict by Nadia on Base.',
  },
}

export function publicAppUrl(): string {
  return (process.env.PUBLIC_APP_URL || 'https://nadia-psi.vercel.app').replace(/\/$/, '')
}

export function relayConfig(): { url: string; token: string } | null {
  const url = (process.env.BAZAAR_RELAY_URL || '').replace(/\/$/, '')
  const token = process.env.BAZAAR_RELAY_TOKEN || ''
  if (!url || !token) return null
  return { url, token }
}

export function cdpConfig(): { keyId: string; keySecret: string } | null {
  const keyId = process.env.CDP_API_KEY_ID || ''
  const keySecret = process.env.CDP_API_KEY_SECRET || ''
  if (!keyId || !keySecret) return null
  return { keyId, keySecret }
}

export const FACILITATOR_BASE = 'https://api.cdp.coinbase.com/platform/v2/x402'
