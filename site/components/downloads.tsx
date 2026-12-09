import { headers } from 'next/headers'
import { formatReleaseDate, RELEASES_URL, type Release } from '@/lib/release'
import { detectOS, isUnsupported, orderDownloads, type VisitorOS } from '@/lib/os'
import { PlatformIcon } from './icons'

/** Download buttons, release line and (for macOS / phones) a note. Renders without request data. */
export function DownloadButtons({ release, os }: { release: Release; os: VisitorOS }) {
  const downloads = orderDownloads(release.downloads, os)
  const date = formatReleaseDate(release.publishedAt)
  return (
    <>
      <div className="downloads">
        {downloads.map((d, i) => (
          <a key={d.id} className={`dl bevel${i === 0 ? ' primary' : ''}`} href={d.url}>
            <PlatformIcon id={d.id} />
            <span className="t">
              <b>Download for {d.label}</b>
              <span>
                {d.detail}
                {d.size && ` · ${d.size}`}
              </span>
            </span>
          </a>
        ))}
      </div>
      <div className="meta">
        {release.version && <span>v{release.version}{date && ` · ${date}`}</span>}
        <a href={release.notesUrl}>Release notes</a>
        <a href={RELEASES_URL}>All releases</a>
      </div>
      {isUnsupported(os) && <p className="note">ArkaneDAW runs on Windows and Linux. A macOS build isn&apos;t available yet.</p>}
    </>
  )
}

/** Same as DownloadButtons, with the visitor's OS (from the request) first. Needs a Suspense boundary. */
export async function PersonalDownloadButtons({
  release,
  searchParams,
}: {
  release: Release
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [h, query] = await Promise.all([headers(), searchParams])
  const forced = typeof query.os === 'string' ? query.os : undefined
  const os = detectOS(h.get('user-agent') ?? '', h.get('sec-ch-ua-platform'), forced)
  return <DownloadButtons release={release} os={os} />
}
