// Small colour marks and name bubbles on what other people have open or selected (patterns, channels, mixer tracks, windows).
import { cn } from '@/lib/utils'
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

/** Tiny name bubbles. Several people in one place: their initials, as in the toolbar. */
export function NameTags({ marks, title = 'here', className }: { marks: Mark[]; title?: string; className?: string }) {
  if (!marks.length) return null
  const one = marks.length === 1
  return (
    <span className={cn('flex shrink-0 items-center gap-[2px]', className)} title={`${marksLabel(marks)} ${one ? 'is' : 'are'} ${title}`} data-marks={marksLabel(marks)}>
      {marks.slice(0, 4).map((m, i) => (
        <span
          key={i}
          className="max-w-[56px] truncate rounded-[3px] px-[3px] text-[8px] font-bold leading-[11px] text-[#14191b] shadow-[0_0_0_1px_rgba(0,0,0,.35)]"
          style={{ background: m.color }}
        >
          {one ? m.name : [...m.name][0]?.toUpperCase()}
        </span>
      ))}
      {marks.length > 4 && <span className="text-[8px] font-bold leading-[11px]">+{marks.length - 4}</span>}
    </span>
  )
}

const TAG_FONT = '700 8px "Noto Sans", system-ui, sans-serif'
/** The same bubble on a canvas, its bottom left corner at x, y. Returns its width. */
export function paintNameTag(g: CanvasRenderingContext2D, name: string, color: string, x: number, y: number): number {
  g.save()
  g.font = TAG_FONT
  const chars = [...name]
  const text = chars.length > 12 ? `${chars.slice(0, 11).join('')}…` : name
  const w = Math.ceil(g.measureText(text).width) + 6
  g.fillStyle = color
  g.beginPath()
  g.roundRect(x, y - 11, w, 11, 2)
  g.fill()
  g.fillStyle = '#14191b'
  g.textAlign = 'left'
  g.textBaseline = 'middle'
  g.fillText(text, x + 3, y - 5)
  g.restore()
  return w
}

export function PatternMarks({ id }: { id: string }) {
  return <NameTags marks={useMarks((p) => p.pattern === id)} title="on this pattern" />
}

export function ChannelTags({ id }: { id: string }) {
  return <NameTags marks={useMarks((p) => p.channels.includes(id))} title="on this channel" />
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
    <>
      <span className="pointer-events-none absolute inset-x-0 top-0 z-10 flex h-[2px]">
        {marks.map((m, i) => (
          <span key={i} className="flex-1" style={{ background: m.color }} />
        ))}
      </span>
      {/* under the track number; a strip is ~32 px wide, so long names are cut */}
      <NameTags marks={marks} title="on this track" className="pointer-events-none absolute inset-x-px top-[17px] z-10 justify-center overflow-hidden [&>span]:max-w-full" />
    </>
  )
}

export function WindowMarks({ id }: { id: string }) {
  return <NameTags marks={useMarks((p) => p.win === id)} title="in this window" />
}
