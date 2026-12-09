import type { Download } from './release'

export type VisitorOS = 'windows' | 'linux' | 'mac' | 'mobile' | 'other'

const KNOWN: VisitorOS[] = ['windows', 'linux', 'mac', 'mobile', 'other']

/**
 * Works out the visitor's OS from the request. `forced` (the ?os= query parameter) wins, for testing.
 * `platformHint` is the Sec-CH-UA-Platform client hint that Chromium browsers send, e.g. "Windows".
 */
export function detectOS(userAgent: string, platformHint: string | null, forced?: string): VisitorOS {
  if (forced && (KNOWN as string[]).includes(forced)) return forced as VisitorOS
  const s = `${(platformHint ?? '').replace(/"/g, '')} ${userAgent}`
  if (/Android|iPhone|iPad|iPod/i.test(s)) return 'mobile'
  if (/Windows|Win32|Win64/i.test(s)) return 'windows'
  if (/mac/i.test(s)) return 'mac'
  if (/Linux|X11|CrOS|Chrome OS/i.test(s)) return 'linux'
  return 'other'
}

/** The visitor's own platform first; the original order otherwise. */
export function orderDownloads(downloads: Download[], os: VisitorOS) {
  return [...downloads].sort((a, b) => Number(b.id === os) - Number(a.id === os))
}

export const isUnsupported = (os: VisitorOS) => os === 'mac' || os === 'mobile'
