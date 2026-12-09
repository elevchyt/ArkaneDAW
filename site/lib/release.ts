import { cacheLife } from 'next/cache'

export const REPO = 'elevchyt/ArkaneDAW'
export const REPO_URL = `https://github.com/${REPO}`
export const RELEASES_URL = `${REPO_URL}/releases`
export const LATEST_URL = `${RELEASES_URL}/latest`

export type PlatformId = 'windows' | 'linux'

export interface Download {
  id: PlatformId
  label: string
  detail: string
  url: string
  size: string
}

export interface Release {
  version: string | null
  /** ISO timestamp of publication, when known. */
  publishedAt: string | null
  notesUrl: string
  checksumsUrl: string | null
  downloads: Download[]
}

// Asset names are fixed by docs/RELEASING.md (the in-app updater matches on them too).
const PLATFORMS: { id: PlatformId; label: string; detail: string; match: RegExp; asset: (version: string) => string }[] = [
  { id: 'windows', label: 'Windows', detail: 'Installer · 64-bit', match: /-x64\.exe$/i, asset: (v) => `ArkaneDAW-${v}-x64.exe` },
  { id: 'linux', label: 'Linux', detail: 'AppImage · x86_64', match: /-x86_64\.AppImage$/i, asset: (v) => `ArkaneDAW-${v}-x86_64.AppImage` },
]

const formatSize = (bytes: number) => `${Math.round(bytes / 1048576)} MB`

/** Full details (sizes, date) from the GitHub API. Rate-limited per IP, so GITHUB_TOKEN is used when set. */
async function fromApi(): Promise<Release | null> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'arkane-daw-site',
  }
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers })
  if (!res.ok) return null
  const json = (await res.json()) as {
    tag_name: string
    html_url: string
    published_at: string | null
    assets: { name: string; size: number; browser_download_url: string }[]
  }
  return {
    version: json.tag_name.replace(/^v/, ''),
    publishedAt: json.published_at,
    notesUrl: json.html_url,
    checksumsUrl: json.assets.find((a) => a.name === 'SHA256SUMS')?.browser_download_url ?? null,
    downloads: PLATFORMS.map((p) => {
      const asset = json.assets.find((a) => p.match.test(a.name))
      return {
        id: p.id,
        label: p.label,
        detail: p.detail,
        url: asset?.browser_download_url ?? json.html_url,
        size: asset ? formatSize(asset.size) : '',
      }
    }),
  }
}

/** API fallback: the releases/latest page redirects to the tag, and asset names follow a fixed pattern. */
async function fromRedirect(): Promise<Release | null> {
  const res = await fetch(LATEST_URL, { redirect: 'manual' })
  const tag = res.headers.get('location')?.match(/\/releases\/tag\/([^/?#]+)/)?.[1]
  if (!tag) return null
  const decoded = decodeURIComponent(tag)
  const version = decoded.replace(/^v/, '')
  const base = `${RELEASES_URL}/download/${tag}`
  return {
    version,
    publishedAt: null,
    notesUrl: `${RELEASES_URL}/tag/${tag}`,
    checksumsUrl: `${base}/SHA256SUMS`,
    downloads: PLATFORMS.map((p) => ({ id: p.id, label: p.label, detail: p.detail, url: `${base}/${p.asset(version)}`, size: '' })),
  }
}

const UNKNOWN: Release = {
  version: null,
  publishedAt: null,
  notesUrl: LATEST_URL,
  checksumsUrl: null,
  downloads: PLATFORMS.map((p) => ({ id: p.id, label: p.label, detail: p.detail, url: LATEST_URL, size: '' })),
}

/** The latest published (non-pre-release) GitHub release, refreshed in the background every 10 minutes. */
export async function getLatestRelease(): Promise<Release> {
  'use cache'
  const release = (await fromApi().catch(() => null)) ?? (await fromRedirect().catch(() => null))
  if (release) {
    cacheLife({ stale: 300, revalidate: 600, expire: 86400 })
    return release
  }
  // GitHub unreachable: link to the releases page and retry soon.
  cacheLife('minutes')
  return UNKNOWN
}

export function formatReleaseDate(iso: string | null) {
  if (!iso) return ''
  return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
}
