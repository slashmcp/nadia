import { bazaarInfo, bazaarOptions, handleBazaar } from '@/lib/bazaar/handler'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(req: Request) {
  return handleBazaar(req, 'read')
}

export async function GET() {
  return bazaarInfo('read')
}

export async function OPTIONS() {
  return bazaarOptions()
}
