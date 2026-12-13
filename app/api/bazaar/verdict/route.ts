import { bazaarOptions, handleBazaar } from '@/lib/bazaar/handler'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(req: Request) {
  return handleBazaar(req, 'verdict')
}

export async function OPTIONS() {
  return bazaarOptions()
}
