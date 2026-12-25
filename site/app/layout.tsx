import type { Metadata, Viewport } from 'next'
import { JetBrains_Mono, Noto_Sans } from 'next/font/google'
import './globals.css'

const sans = Noto_Sans({ variable: '--font-noto-sans', subsets: ['latin'] })
const mono = JetBrains_Mono({ variable: '--font-jetbrains-mono', subsets: ['latin'] })

const description =
  'Free, open-source pattern-based DAW for Linux and Windows: channel rack, piano roll, playlist and mixer, 13 instruments, 19 effects, VST3 / VST2 / CLAP hosting and live collaboration.'

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000',
  ),
  title: 'ArkaneDAW — a free, pattern-based DAW',
  description,
  openGraph: { title: 'ArkaneDAW', description, url: '/', siteName: 'ArkaneDAW', type: 'website' },
  twitter: { card: 'summary_large_image', title: 'ArkaneDAW', description },
}

export const viewport: Viewport = { themeColor: '#3a4448', colorScheme: 'dark' }

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  )
}
