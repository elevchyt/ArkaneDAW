import type { PlatformId } from '@/lib/release'

/** Simple geometric marks for the download buttons. */
export function PlatformIcon({ id }: { id: PlatformId }) {
  if (id === 'windows') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path fill="currentColor" d="M3 5.5 10.5 4.4v7.1H3zM11.5 4.3 21 3v8.5h-9.5zM3 12.5h7.5v7.1L3 18.5zM11.5 12.5H21V21l-9.5-1.3z" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M4 17l5-5-5-5M12 19h8" />
    </svg>
  )
}
