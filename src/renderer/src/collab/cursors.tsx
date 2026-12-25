// Other people's pointers. A position is sent in units of what the pointer is over (tick + track in the playlist,
// tick + key in the piano roll, a place inside a channel row, mixer strip or window), so it points at the same thing
// on every screen, whatever each person's zoom, scroll and window layout.
// Positions never go through React: they arrive ~30 times a second and are eased on every frame.
import { useEffect, useRef } from 'react'
import { getProject } from '@/store/project'
import { useUI } from '@/store/ui'
import type { Presence } from './protocol'
import { inSession, useCollab } from './store'

type Cur = NonNullable<Presence['cur']>
type XY = { x: number; y: number }

/** A canvas with its own coordinates. Both directions use px from the element's top-left corner. */
export interface CursorSurface {
  el: () => HTMLElement | null
  /** null: this part of the element has no document position (rulers, keys…), use the window instead */
  toDoc: (p: XY) => (XY & { c?: string }) | null
  /** null: not on screen here */
  toScreen: (p: XY & { c?: string }) => XY | null
}
const surfaces = new Map<string, CursorSurface>()
export function cursorSurface(id: string, s: CursorSurface): () => void {
  surfaces.set(id, s)
  return () => void (surfaces.get(id) === s && surfaces.delete(id))
}

/** Marks an element pointers can be placed on. `px`: measure in pixels (same layout for everyone), else in fractions. */
export const cursorAnchor = (id: string, px?: boolean): Record<string, string> => (px ? { 'data-cur': id, 'data-cur-px': '' } : { 'data-cur': id })

const round = (n: number): number => Math.round(n * 1000) / 1000

function locate(target: Element | null, x: number, y: number): Cur {
  for (const [s, f] of surfaces) {
    const el = f.el()
    if (!el || !target || !el.contains(target)) continue
    const r = el.getBoundingClientRect()
    const at = f.toDoc({ x: x - r.left, y: y - r.top })
    if (at) return { s, ...at, x: round(at.x), y: round(at.y) }
  }
  const el = target?.closest<HTMLElement>('[data-cur]')
  if (!el) return { s: 'app', x: round(x / innerWidth), y: round(y / innerHeight) }
  const r = el.getBoundingClientRect()
  const s = el.dataset.cur!
  const px = 'curPx' in el.dataset
  const cur: Cur = { s, x: round((x - r.left) / (px ? 1 : r.width)), y: round((y - r.top) / (px ? 1 : r.height)) }
  if (s.startsWith('ch:')) cur.c = useUI.getState().currentPattern ?? undefined
  return cur
}

/** Where a shared position is on this screen, and what must be under it for it to be visible. */
function resolve(cur: Cur, x: number, y: number): (XY & { el: Element | null }) | null {
  if (cur.s === 'app') return { x: x * innerWidth, y: y * innerHeight, el: null }
  const f = surfaces.get(cur.s)
  const el = f ? f.el() : document.querySelector<HTMLElement>(`[data-cur="${CSS.escape(cur.s)}"]`)
  if (!el) return null
  const r = el.getBoundingClientRect()
  if (f) {
    const at = f.toScreen({ x, y, c: cur.c })
    return at && { x: r.left + at.x, y: r.top + at.y, el }
  }
  const px = 'curPx' in el.dataset
  return { x: r.left + x * (px ? 1 : r.width), y: r.top + y * (px ? 1 : r.height), el }
}

// ── receiving ─────────────────────────────────────────────────────────────────
interface Remote {
  cur: Cur
  /** eased position, in the surface's units */
  x: number
  y: number
  shown: boolean
}
const remotes = new Map<string, Remote>()
const nodes = new Map<string, HTMLDivElement>()
let raf = 0
let last = 0
let frame = 0

export function receiveCursor(id: string, cur: Presence['cur']): void {
  if (!cur || typeof cur.s !== 'string' || !Number.isFinite(cur.x) || !Number.isFinite(cur.y)) {
    remotes.delete(id)
    const n = nodes.get(id)
    if (n) n.style.opacity = '0'
    return
  }
  const r = remotes.get(id)
  if (r && r.cur.s === cur.s && r.cur.c === cur.c && r.shown) r.cur = cur
  else remotes.set(id, { cur, x: cur.x, y: cur.y, shown: false })
  if (!raf) {
    last = performance.now()
    raf = requestAnimationFrame(step)
  }
}

export function resetCursors(): void {
  remotes.clear()
  for (const n of nodes.values()) n.style.opacity = '0'
}

function step(now: number): void {
  raf = remotes.size ? requestAnimationFrame(step) : 0
  // ~40 ms easing: hides the gaps between messages without trailing behind
  const k = 1 - Math.exp(-(now - last) / 40)
  last = now
  frame++
  for (const [id, r] of remotes) {
    const n = nodes.get(id)
    if (!n) continue
    r.x += (r.cur.x - r.x) * k
    r.y += (r.cur.y - r.y) * k
    const at = resolve(r.cur, r.x, r.y)
    const inside = !!at && at.x >= 0 && at.y >= 0 && at.x < innerWidth && at.y < innerHeight
    // behind another window? (asked now and then: hit testing every frame is wasteful)
    if (!inside) r.shown = false
    else if (!at.el) r.shown = true
    else if (!r.shown || frame % 6 === 0) {
      const top = document.elementFromPoint(at.x, at.y)
      r.shown = !!top && at.el.contains(top)
    }
    if (!r.shown || !at) {
      n.style.opacity = '0'
      continue
    }
    const other = r.cur.s.startsWith('ch:') && r.cur.c !== undefined && r.cur.c !== useUI.getState().currentPattern
    n.style.transform = `translate3d(${at.x}px, ${at.y}px, 0)`
    n.style.opacity = other ? '0.55' : '1'
    // same channel row, but they are looking at another pattern's steps
    const note = other ? (getProject().patterns.find((p) => p.id === r.cur.c)?.name ?? '') : ''
    if (n.dataset.note !== note) n.dataset.note = note
  }
}

// ── sending ───────────────────────────────────────────────────────────────────
const SEND_MS = 33

/** Follow this window's pointer and report where it is while others are here to see it. */
export function trackCursor(send: (cur: Presence['cur']) => void): () => void {
  let timer = 0
  let sentAt = 0
  let sent = ''
  let x = 0
  let y = 0
  let target: Element | null = null
  const flush = () => {
    timer = 0
    sentAt = performance.now()
    if (!inSession()) return
    const cur = target && locate(target.isConnected ? target : document.elementFromPoint(x, y), x, y)
    const key = JSON.stringify(cur)
    if (key === sent) return
    sent = key
    send(cur)
  }
  const soon = () => {
    if (timer || useCollab.getState().status !== 'live' || !useCollab.getState().others.length) return
    timer = window.setTimeout(flush, Math.max(0, SEND_MS - (performance.now() - sentAt)))
  }
  const move = (e: MouseEvent) => {
    x = e.clientX
    y = e.clientY
    target = e.target instanceof Element ? e.target : document.documentElement
    soon()
  }
  const leave = () => {
    target = null
    soon()
  }
  // someone joined (or we reconnected): tell them where we are
  const off = useCollab.subscribe((s, p) => {
    if (s.others === p.others && s.status === p.status) return
    sent = ''
    if (target) soon()
  })
  const opts = { capture: true, passive: true } as const
  window.addEventListener('pointermove', move, opts)
  window.addEventListener('dragover', move, opts)
  window.addEventListener('wheel', move, opts)
  document.documentElement.addEventListener('mouseleave', leave)
  return () => {
    off()
    clearTimeout(timer)
    window.removeEventListener('pointermove', move, opts)
    window.removeEventListener('dragover', move, opts)
    window.removeEventListener('wheel', move, opts)
    document.documentElement.removeEventListener('mouseleave', leave)
  }
}

// ── drawing ───────────────────────────────────────────────────────────────────
/** Mounted once in App, above the windows and below dialogs. */
export function CursorLayer() {
  const others = useCollab((s) => s.others)
  if (!others.length) return null
  return (
    <div className="pointer-events-none fixed inset-0 z-[45] overflow-hidden" aria-hidden>
      {others.map((p) => (
        <Pointer key={p.id} id={p.id} name={p.name} color={p.color} />
      ))}
    </div>
  )
}

function Pointer({ id, name, color }: { id: string; name: string; color: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (ref.current) nodes.set(id, ref.current)
    return () => void nodes.delete(id)
  }, [id])
  return (
    <div ref={ref} data-cursor={name} className="collab-pointer absolute left-0 top-0 opacity-0 transition-opacity duration-150 will-change-transform">
      <svg width="16" height="18" viewBox="0 0 16 18" className="block drop-shadow-[0_1px_2px_rgba(0,0,0,.6)]">
        <path d="M1 1 L1 14.2 L4.7 10.9 L7.2 16.6 L9.7 15.5 L7.2 9.9 L12.3 9.6 Z" fill={color} stroke="#14191b" strokeWidth="1" strokeLinejoin="round" />
      </svg>
      <span className="collab-name absolute left-[12px] top-[15px] whitespace-nowrap rounded-[3px] px-1.5 py-px text-[10px] font-semibold leading-[14px] text-[#14191b] shadow-[0_1px_3px_rgba(0,0,0,.5)]" style={{ background: color }}>
        {name}
      </span>
    </div>
  )
}
