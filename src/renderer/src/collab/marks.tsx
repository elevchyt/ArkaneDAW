// Small colour marks on what other people have open or selected (patterns, channels, mixer tracks, windows).
import type { Presence } from './protocol'
import { useCollab } from './store'

type Where = Omit<Presence, 'cur'>
export interface Mark {
  name: string
  color: string
}
const NONE: Mark[] = []

/** The others `at` holds true for. Outside a session this never re-renders anything. */
export function useMarks(at: (p: Where) => boolean): Mark[] {
  // a string, so the result is stable while nothing changes
  const key = useCollab((s) => (s.others.length ? s.others.filter((p) => s.presence[p.id] && at(s.presence[p.id])).map((p) => `${p.color}${p.name}`).join('\n') : ''))
  return key ? key.split('\n').map((k) => ({ color: k.slice(0, 7), name: k.slice(7) })) : NONE
}

export const marksLabel = (m: Mark[]): string => m.map((x) => x.name).join(', ')

export function MarkDots({ marks, size = 6, title = 'here' }: { marks: Mark[]; size?: number; title?: string }) {
  if (!marks.length) return null
  return (
    <span className="flex shrink-0 items-center gap-[2px]" title={`${marksLabel(marks)} ${marks.length > 1 ? 'are' : 'is'} ${title}`} data-marks={marksLabel(marks)}>
      {marks.slice(0, 5).map((m, i) => (
        <span key={i} className="rounded-full" style={{ width: size, height: size, background: m.color, boxShadow: '0 0 0 1px rgba(0,0,0,.35)' }} />
      ))}
    </span>
  )
}

export function PatternMarks({ id }: { id: string }) {
  return <MarkDots marks={useMarks((p) => p.pattern === id)} title="on this pattern" />
}

/** A stripe down the left edge of a channel rack row, split between the people who have it selected. */
export function ChannelMark({ id }: { id: string }) {
  const marks = useMarks((p) => p.channels.includes(id))
  if (!marks.length) return null
  return (
    <span className="absolute inset-y-[3px] left-0 flex w-[3px] flex-col overflow-hidden rounded-r-[2px]" title={`${marksLabel(marks)} on this channel`} data-marks={marksLabel(marks)}>
      {marks.map((m, i) => (
        <span key={i} className="flex-1" style={{ background: m.color }} />
      ))}
    </span>
  )
}

export function MixerMark({ index }: { index: number }) {
  const marks = useMarks((p) => p.mixer === index)
  if (!marks.length) return null
  return (
    <span className="pointer-events-none absolute inset-x-0 top-0 z-10 flex h-[2px]" data-marks={marksLabel(marks)}>
      {marks.map((m, i) => (
        <span key={i} className="flex-1" style={{ background: m.color }} />
      ))}
    </span>
  )
}

export function WindowMarks({ id }: { id: string }) {
  return <MarkDots marks={useMarks((p) => p.win === id)} title="in this window" />
}
