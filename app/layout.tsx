import { Analytics } from '@vercel/analytics/next'
import type { Metadata, Viewport } from 'next'
import { AuthSessionProvider } from '@/components/session-provider'
import './globals.css'

export const metadata: Metadata = {
  title: 'Nadia — Meet Glazyr',
  description: 'Talk with Nadia, the front door to Glazyr. Ask about a faster, local way to read the web.',
  applicationName: 'Glazyr',
  icons: {
    icon: '/icon.svg',
    apple: '/apple-icon.png',
  },
}

export const viewport: Viewport = {
  colorScheme: 'dark',
  themeColor: '#0d1011',
  width: 'device-width',
  initialScale: 1,
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="bg-background">
      <body className="font-sans antialiased">
        <AuthSessionProvider>{children}</AuthSessionProvider>
        {process.env.NODE_ENV === 'production' && <Analytics />}
      </body>
    </html>
  )
}
