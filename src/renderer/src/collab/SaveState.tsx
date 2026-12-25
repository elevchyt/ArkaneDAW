// "Is my work safe?" in a live session, for the toolbar and the dialog.
import { useEffect, useState } from 'react'
import { Cloud, CloudOff, LoaderCircle } from 'lucide-react'
import { useCollab } from './store'

export function SaveState({ long }: { long?: boolean }) {
  const status = useCollab((s) => s.status)
  const pending = useCollab((s) => s.unsaved > 0)
  const count = useCollab((s) => s.unsaved)
  // changes are normally confirmed within a blink: only say "saving" when it takes a moment
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!pending) return setSlow(false)
    const t = setTimeout(() => setSlow(true), 700)
    return () => clearTimeout(t)
  }, [pending])
  if (status === 'off' || status === 'connecting') return null
  const [Icon, color, text, more] =
    status === 'reconnecting'
      ? [CloudOff, '#ffb454', 'Reconnecting', count ? 'Keep working: your changes are kept here and sent as soon as the connection is back.' : 'Keep working: what you change is sent as soon as the connection is back.']
      : slow
        ? [LoaderCircle, '#d6dde0', 'Saving', 'Sending your latest changes.']
        : [Cloud, '#8fe34a', 'All changes saved', 'Every change is saved to the session the moment you make it.']
  return (
    <span className="flex min-w-0 shrink-0 items-center gap-1 text-[10px]" title={more} data-save-state={text}>
      <Icon size={11} className={Icon === LoaderCircle ? 'animate-spin' : undefined} style={{ color }} />
      <span className="truncate" style={{ color }}>
        {text}
      </span>
      {long && <span className="whitespace-normal text-fl-dim">{more}</span>}
    </span>
  )
}
