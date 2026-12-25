// The clip area: canvas rendering + FL tool interactions.
import { useEffect, useRef } from 'react'
import { useProject, getProject } from '@/store/project'
import { useUI, type Tool } from '@/store/ui'
import { useTransport, playhead } from '@/store/transport'
import { PLAYLIST_TRACKS, PPQ, type AutomationPoint, type Clip } from '@/store/types'
import { barTicks, beatTicks } from '@/audio/sequence'
import { transport } from '@/audio/transport'
import { uid } from '@/store/factory'
import {
  clipsInRect,
  clipAt,
  formatPos,
  headerHeight,
  hitZone,
  snapFloor,
  snapRound,
  snapTicks,
  tickToX,
  trackAtY,
  xToTick,
  zoomAround,
  fadeZone,
  type FadeZone,
  type View,
  type Zone
} from './geometry'
import { clampMove, cloneShifted, moveClips, paintRepeat, resizeRight, sliceTracks, sliceTrim, slipClip, stretchClip, trimLeft, withGroups } from './ops'
import { zeroCrossTick } from '@/audio/clips'
import { getBuffer } from '@/audio/samples'
import { addPoint, hitHandle, hitPoint, movePoint, removePoint, segmentAt, setTension, tensionFromDrag } from './automation'
import { autoMapper, drawGrid, drawLiveTake, clipLabel } from './render'
import { liveTakes, onLiveTakesChange } from '@/audio/audio-recording'
import { effectiveSnap, getPl, mouse, setSelection, setTrackZoom, usePlaylist, viewport } from './state'
import {
  clipMaxLen,
  clipWrap,
  commitClips,
  currentSource,
  deleteClips,
  makeClip,
  selectSource,
  setAutomationPoints,
  sourceLength
} from './actions'
import { openClipMenu } from './menus'
import { openPatternEditor } from './open'
import { handleGridDrop } from './drop'
import { setTimeSelection } from './Ruler'
import { rightShiftHeld } from '@/shell/rightShift'
import { cursorSurface } from '@/collab/cursors'
import { paintNameTag } from '@/collab/marks'
import { useCollab } from '@/collab/store'

type Drag =
  | { kind: 'move'; before: Clip[]; moving: Clip[]; add: boolean; anchor: Clip; downTick: number; downTrack: number; label: string; preview: Clip[] }
  | { kind: 'resize'; side: 'left' | 'right'; before: Clip[]; ids: Set<string>; anchor: Clip; downTick: number; preview: Clip[] }
  | { kind: 'slip'; before: Clip[]; ids: Set<string>; downTick: number; preview: Clip[] }
  /** downX / downY / moved: a right-press held still on the background turns into a temporary slice */
  | { kind: 'delete'; before: Clip[]; removed: Set<string>; preview: Clip[]; downX?: number; downY?: number; moved?: boolean }
  | { kind: 'mute'; before: Clip[]; touched: Set<string>; to: boolean; preview: Clip[] }
  | { kind: 'paint'; before: Clip[]; proto: Clip; added: Clip[]; preview: Clip[] }
  /** time: Ctrl+drag, which also sets the time selection (Ctrl+click without dragging clears it) */
  | { kind: 'rubber'; x0: number; y0: number; x1: number; y1: number; base: Set<string>; time?: boolean }
  /** t: ticks, cy: content y (scroll included). vertical: Shift held. temp: from a right-press hold */
  /** follow: Right-Shift knife, a straight line that moves with the pointer */
  | { kind: 'slice'; t0: number; cy0: number; t1: number; cy1: number; vertical: boolean; temp?: boolean; follow?: boolean }
  | { kind: 'zoomRect'; x0: number; x1: number; moved: boolean }
  | { kind: 'pan'; sx: number; sy: number; scrollTick: number; scrollY: number }
  | { kind: 'auto'; clip: Clip; autoId: string; before: AutomationPoint[]; points: AutomationPoint[]; index: number; mode: 'point' | 'tension'; orig: number; downY: number; bh: number; by: number }
  | { kind: 'scrub' }
  | { kind: 'fade'; zone: FadeZone; clip: Clip; before: Clip[]; downY: number; preview: Clip[] }

interface Hit {
  clip: Clip
  zone: Zone
  x: number // clip rect, local px
  y: number
  w: number
  h: number
  th: number
}

const isFadeZone = (z: Zone): z is FadeZone => z === 'fadeIn' || z === 'fadeOut' || z === 'fadeInCurve' || z === 'fadeOutCurve'

const TOOL_CURSOR: Partial<Record<Tool, string>> = {
  delete: 'not-allowed',
  slice: 'crosshair',
  zoom: 'zoom-in',
  select: 'crosshair',
  play: 'pointer',
  slip: 'col-resize',
  mute: 'pointer'
}

/** On-screen knife line: the drag line; a straight one spans the whole tracks it cuts. */
function sliceLineOf(d: { t0: number; cy0: number; t1: number; cy1: number }, v: View, off: Float64Array): { x0: number; y0: number; x1: number; y1: number } {
  if (d.t0 !== d.t1) return { x0: tickToX(v, d.t0), y0: d.cy0 - v.scrollY, x1: tickToX(v, d.t1), y1: d.cy1 - v.scrollY }
  const a = trackAtY(off, Math.min(d.cy0, d.cy1))
  const b = trackAtY(off, Math.max(d.cy0, d.cy1))
  const x = tickToX(v, d.t0)
  return { x0: x, y0: off[a] - v.scrollY, x1: x, y1: off[b + 1] - v.scrollY }
}

export function Grid({ offsets }: { offsets: Float64Array }) {
  const holdTimer = useRef(0)
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const offsetsRef = useRef(offsets)
  offsetsRef.current = offsets
  const drag = useRef<Drag | null>(null)
  const raf = useRef(0)
  const size = useRef({ w: 0, h: 0 })

  const view = (): View => {
    const s = getPl()
    return { scrollTick: s.scrollTick, ppt: s.ppt, scrollY: s.scrollY, vZoom: s.vZoom }
  }

  // ── painting ────────────────────────────────────────────────────────────────
  const paint = () => {
    raf.current = 0
    const cv = canvasRef.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const dpr = window.devicePixelRatio || 1
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const p = getProject()
    const d = drag.current
    const pl = getPl()
    const v0 = view()
    drawGrid({
      ctx,
      w: size.current.w,
      h: size.current.h,
      view: v0,
      offsets: offsetsRef.current,
      project: p,
      clips: d && 'preview' in d ? d.preview : p.playlist.clips,
      selected: pl.selected,
      bar: barTicks(p),
      timeSel: pl.timeSel,
      autoOverride: d?.kind === 'auto' ? { id: d.autoId, points: d.points } : null,
      rubber: d?.kind === 'rubber' ? d : d?.kind === 'zoomRect' && d.moved ? { x0: d.x0, x1: d.x1, y0: 0, y1: size.current.h } : null,
      sliceLine: d?.kind === 'slice' ? sliceLineOf(d, v0, offsetsRef.current) : null,
      onAsset: requestPaint
    })
    paintOthers(ctx, v0, d && 'preview' in d ? d.preview : p.playlist.clips)
  }
  /** Live session: an outline in their colour around the clips other people have selected, with their name. */
  const paintOthers = (ctx: CanvasRenderingContext2D, v: View, clips: readonly Clip[]) => {
    const { others, presence } = useCollab.getState()
    const people = others.map((who) => ({ who, ids: new Set(presence[who.id]?.sel) })).filter((p) => p.ids.size)
    if (!people.length) return
    const off = offsetsRef.current
    const width = ctx.canvas.clientWidth
    const seen = clips.filter((c) => tickToX(v, c.start + c.length) > 0 && tickToX(v, c.start) < width && people.some((p) => p.ids.has(c.id)))
    // several people on one clip: outlines inside each other, names next to each other
    const nested = new Map<string, number>()
    const tagEnd = new Map<string, number>()
    for (const { who, ids } of people) {
      const first = new Map<number, Clip>()
      ctx.strokeStyle = who.color
      ctx.lineWidth = 1.5
      for (const c of seen) {
        if (!ids.has(c.id)) continue
        const n = nested.get(c.id) ?? 0
        nested.set(c.id, n + 1)
        const d = 1 + n * 2
        ctx.strokeRect(tickToX(v, c.start) + d, off[c.track] - v.scrollY + d + 0.5, Math.max(2, c.length * v.ppt - 2 * d), Math.max(2, off[c.track + 1] - off[c.track] - 2 * d - 1))
        const f = first.get(c.track)
        if (!f || c.start < f.start) first.set(c.track, c)
      }
      // one name per track is enough for a block of clips
      for (const c of first.values()) {
        const x = tagEnd.get(c.id) ?? Math.max(1, tickToX(v, c.start) + 1)
        tagEnd.set(c.id, x + 1 + paintNameTag(ctx, who.name, who.color, x, off[c.track + 1] - v.scrollY - 1))
      }
    }
  }
  const requestPaint = () => {
    if (!raf.current) raf.current = requestAnimationFrame(paint)
  }

  const paintOverlay = (tick: number) => {
    const cv = overlayRef.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const dpr = window.devicePixelRatio || 1
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const { w, h } = size.current
    ctx.clearRect(0, 0, w, h)
    const t = useTransport.getState()
    if (t.mode !== 'song') return
    const v = view()
    let x = tickToX(v, tick)
    if (t.playing && w > 24 && (x > w - 4 || x < 0)) {
      // FL page-follows the playhead. Setting scrollTick re-enters via the store subscription,
      // so only scroll when it actually changes.
      const next = Math.max(0, tick - 8 / v.ppt)
      if (Math.abs(next - getPl().scrollTick) > 0.5) {
        getPl().set({ scrollTick: next })
        return
      }
    }
    for (const take of liveTakes().values()) drawLiveTake(ctx, v, offsetsRef.current, w, take, take.endTick ?? tick)
    if (x < -2 || x > w + 2) return
    ctx.fillStyle = 'rgba(125,255,60,0.18)'
    ctx.fillRect(Math.round(x) - 2, 0, 5, h)
    ctx.fillStyle = '#7dff3c'
    ctx.fillRect(Math.round(x), 0, 1, h)
  }

  useEffect(() => {
    const wrap = wrapRef.current!
    const fit = () => {
      const r = wrap.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      size.current = { w: r.width, h: r.height }
      viewport.w = r.width
      viewport.h = r.height
      for (const cv of [canvasRef.current, overlayRef.current]) {
        if (!cv) continue
        cv.width = Math.max(1, Math.round(r.width * dpr))
        cv.height = Math.max(1, Math.round(r.height * dpr))
        cv.style.width = `${r.width}px`
        cv.style.height = `${r.height}px`
      }
      paint()
      paintOverlay(playhead.tick)
    }
    const ro = new ResizeObserver(fit)
    ro.observe(wrap)
    // UI zoom changes devicePixelRatio without resizing the box in CSS px; the window 'resize' event does fire.
    window.addEventListener('resize', fit)
    fit()
    const un1 = useProject.subscribe(requestPaint)
    const un2 = usePlaylist.subscribe(() => {
      requestPaint()
      paintOverlay(playhead.tick)
    })
    const un3 = playhead.subscribe(paintOverlay)
    const un4 = useTransport.subscribe(() => paintOverlay(playhead.tick))
    const un5 = useUI.subscribe((s, prev) => {
      if (s.globalSnap !== prev.globalSnap) requestPaint()
    })
    const un6 = onLiveTakesChange(() => paintOverlay(playhead.tick))
    const un7 = useCollab.subscribe((s, prev) => {
      if (s.others !== prev.others || s.presence !== prev.presence) requestPaint()
    })
    // others' pointers: x = ticks, y = track + how far down it
    const un8 = cursorSurface('playlist', {
      el: () => wrapRef.current,
      toDoc: ({ x, y }) => {
        const v = view()
        const off = offsetsRef.current
        const cy = y + v.scrollY
        const t = trackAtY(off, cy)
        return { x: xToTick(v, x), y: t + (cy - off[t]) / (off[t + 1] - off[t]) }
      },
      toScreen: ({ x, y }) => {
        const v = view()
        const off = offsetsRef.current
        const t = Math.min(off.length - 2, Math.max(0, Math.floor(y)))
        return { x: tickToX(v, x), y: off[t] + (y - t) * (off[t + 1] - off[t]) - v.scrollY }
      }
    })
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', fit)
      un1()
      un2()
      un3()
      un4()
      un5()
      un6()
      un7()
      un8()
      cancelAnimationFrame(raf.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(requestPaint, [offsets])

  // ── wheel ───────────────────────────────────────────────────────────────────
  useEffect(() => {
    const wrap = wrapRef.current!
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = wrap.getBoundingClientRect()
      const x = e.clientX - r.left
      const y = e.clientY - r.top
      const pl = getPl()
      const v = view()
      const dy = e.deltaY || e.deltaX
      if (e.ctrlKey || e.metaKey) {
        pl.set(zoomAround(v, x, dy < 0 ? 1.18 : 1 / 1.18))
      } else if (e.altKey) {
        setTrackZoom(v.vZoom * (dy < 0 ? 1.12 : 1 / 1.12), y)
      } else if (e.shiftKey) {
        pl.set({ scrollTick: Math.max(0, v.scrollTick + dy / v.ppt) })
      } else {
        const total = offsetsRef.current[offsetsRef.current.length - 1]
        pl.set({
          scrollY: Math.max(0, Math.min(total - size.current.h + 20, v.scrollY + e.deltaY)),
          scrollTick: Math.max(0, v.scrollTick + e.deltaX / v.ppt)
        })
      }
    }
    wrap.addEventListener('wheel', onWheel, { passive: false })
    return () => wrap.removeEventListener('wheel', onWheel)
  }, [])

  // ── hit testing ─────────────────────────────────────────────────────────────
  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect()
    const x = e.clientX - r.left
    const y = e.clientY - r.top
    const v = view()
    const off = offsetsRef.current
    const track = trackAtY(off, y + v.scrollY)
    return { x, y, tick: xToTick(v, x), track, v }
  }

  const hitAt = (x: number, y: number, clips: readonly Clip[]): Hit | null => {
    const v = view()
    const off = offsetsRef.current
    const cy = y + v.scrollY
    if (cy < 0 || cy >= off[off.length - 1]) return null
    const track = trackAtY(off, cy)
    const tick = xToTick(v, x)
    const clip = clipAt(clips, tick, track)
    if (!clip) return null
    const top = off[track] - v.scrollY + 1
    const th = off[track + 1] - off[track]
    const rect = (c: Clip) => ({ x: tickToX(v, c.start), y: top, w: c.length * v.ppt, h: th - 2, th })
    // fade handles of every audio clip under the pointer (crossfades overlap: the lower clip's fade-out too)
    for (let i = clips.length - 1; i >= 0; i--) {
      const c = clips[i]
      if (c.track !== track || c.kind !== 'audio' || tick < c.start - 8 / v.ppt || tick > c.start + c.length + 8 / v.ppt) continue
      const r = rect(c)
      const fz = fadeZone(c, x - r.x, y - top, r.w, r.h, th, v.ppt)
      if (fz) return { clip: c, zone: fz, ...r }
    }
    const r = rect(clip)
    return { clip, zone: hitZone(x - r.x, y - top, r.w, r.h), ...r }
  }

  const gridSize = (alt: boolean): number => (alt ? 1 : snapTicks(effectiveSnap(), getPl().ppt, barTicks(getProject()), beatTicks(getProject())))

  // ── pointer handlers ────────────────────────────────────────────────────────
  const onPointerDown = (e: React.PointerEvent) => {
    const cv = canvasRef.current!
    const { x, y, tick, track, v } = local(e)
    const p = getProject()
    const clips = p.playlist.clips
    const ui = useUI.getState()
    const tool = ui.playlistTool
    const grid = gridSize(e.altKey)
    const hit = hitAt(x, y, clips)
    const pl = getPl()
    const start = (d: Drag) => {
      drag.current = d
      cv.setPointerCapture(e.pointerId)
      requestPaint()
    }

    if (e.button === 1) {
      e.preventDefault()
      return start({ kind: 'pan', sx: e.clientX, sy: e.clientY, scrollTick: v.scrollTick, scrollY: v.scrollY })
    }
    // Right-Shift + left press (any tool): a straight knife line that follows the pointer (snapped to the grid,
    // Alt = 1 tick); dragging up/down spans more tracks, release slices every clip it crosses
    if (e.button === 0 && rightShiftHeld(e)) {
      const t0 = snapRound(tick, grid)
      useUI.getState().setHint('Slice: release to cut (drag up/down for more tracks, Alt: no snap)')
      return start({ kind: 'slice', t0, cy0: y + v.scrollY, t1: t0, cy1: y + v.scrollY, vertical: true, follow: true })
    }
    // clip menu: top-left arrow of the header
    if (e.button === 0 && hit && hit.zone === 'header' && x - Math.max(hit.x, 0) < 12 && hit.w > 14) {
      openClipMenu(e, hit.clip)
      return
    }
    // Ctrl+drag = select from any tool
    if (e.button === 0 && (e.ctrlKey || e.metaKey)) {
      const base = e.shiftKey ? new Set(pl.selected) : new Set<string>()
      if (!e.shiftKey) setSelection([])
      return start({ kind: 'rubber', x0: x, y0: y, x1: x, y1: y, base, time: true })
    }

    const zcAdjust = pl.zeroCross ? (c: Clip, t: number) => zeroCrossTick(p, c, t, getBuffer(c.ref)) : undefined
    // Right-Shift + right-click (or Shift + right-click with the Slice tool): slice and delete the smaller part
    if (e.button === 2 && hit && (rightShiftHeld(e) || (tool === 'slice' && e.shiftKey))) {
      const t = snapRound(tick, grid)
      commitClips('Trim clip', clips, sliceTrim(clips, hit.clip.id, zcAdjust ? zcAdjust(hit.clip, t) : t, uid))
      return
    }

    if (e.button === 2) {
      if (tool === 'zoom') {
        pl.set(zoomAround(v, x, 1 / 2))
        return
      }
      if (hit && hit.clip.kind === 'automation' && hit.zone === 'body' && hit.th >= 40) {
        const a = p.automations.find((q) => q.id === hit.clip.ref)
        if (a) {
          const hh = headerHeight(hit.th)
          const m = autoMapper(v, hit.clip, hit.y + hh, hit.h - hh)
          const i = hitPoint(a.points, m, x, y)
          if (i >= 0) {
            setAutomationPoints(a.id, removePoint(a.points, i), 'Delete automation point')
            return
          }
        }
      }
      // right-click / right-drag = delete
      const removed = hit ? withGroups(clips, [hit.clip.id]) : new Set<string>()
      const del: Drag = { kind: 'delete', before: clips, removed, preview: clips.filter((c) => !removed.has(c.id)), downX: x, downY: y }
      start(del)
      if (!hit && (tool === 'draw' || tool === 'paint' || tool === 'mute')) {
        // right-press held still on the background = temporary Slice tool (FL "click and hold" function)
        window.clearTimeout(holdTimer.current)
        holdTimer.current = window.setTimeout(() => {
          if (drag.current !== del || del.moved || del.removed.size) return
          const vv = view()
          const t0 = snapRound(xToTick(vv, x), gridSize(false))
          drag.current = { kind: 'slice', t0, cy0: y + vv.scrollY, t1: t0, cy1: y + vv.scrollY, vertical: false, temp: true }
          cv.style.cursor = 'crosshair'
          useUI.getState().setHint('Slice: drag across the clips to cut them, release to slice (Shift: straight line, Alt: no snap)')
          requestPaint()
        }, 350)
      }
      return
    }
    if (e.button !== 0) return

    // audio clip fade handles (any editing tool)
    if (hit && isFadeZone(hit.zone) && (tool === 'draw' || tool === 'paint' || tool === 'select')) {
      if ((hit.zone === 'fadeIn' || hit.zone === 'fadeOut') && canvasRef.current) canvasRef.current.style.cursor = 'grabbing'
      return start({ kind: 'fade', zone: hit.zone, clip: hit.clip, before: clips, downY: y, preview: clips })
    }

    switch (tool) {
      case 'zoom':
        return start({ kind: 'zoomRect', x0: x, x1: x, moved: false })
      case 'play':
        if (useTransport.getState().mode !== 'song') transport.setMode('song')
        transport.seek(Math.max(0, tick))
        void transport.play()
        return start({ kind: 'scrub' })
      case 'slice': {
        const t0 = snapRound(tick, grid)
        return start({ kind: 'slice', t0, cy0: y + v.scrollY, t1: t0, cy1: y + v.scrollY, vertical: e.shiftKey })
      }
      case 'delete': {
        const removed = hit ? withGroups(clips, [hit.clip.id]) : new Set<string>()
        return start({ kind: 'delete', before: clips, removed, preview: clips.filter((c) => !removed.has(c.id)) })
      }
      case 'mute': {
        if (!hit) return
        const to = !hit.clip.muted
        const touched = withGroups(clips, [hit.clip.id])
        return start({ kind: 'mute', before: clips, touched, to, preview: clips.map((c) => (touched.has(c.id) ? { ...c, muted: to } : c)) })
      }
      case 'slip': {
        if (!hit) return
        const ids = pl.selected.has(hit.clip.id) ? new Set(pl.selected) : withGroups(clips, [hit.clip.id])
        return start({ kind: 'slip', before: clips, ids, downTick: tick, preview: clips })
      }
      case 'select': {
        if (hit) {
          let sel = new Set(pl.selected)
          if (e.shiftKey) {
            if (sel.has(hit.clip.id)) sel.delete(hit.clip.id)
            else sel.add(hit.clip.id)
          } else if (!sel.has(hit.clip.id)) sel = new Set([hit.clip.id])
          setSelection(sel)
          sel = new Set(getPl().selected) // with the rest of any group
          if (!sel.has(hit.clip.id)) return
          if (hit.zone === 'left' || hit.zone === 'right') return start(resizeDrag(hit, clips, sel, tick))
          return start(moveDrag(hit.clip, clips, sel, tick, track, false))
        }
        const base = e.shiftKey ? new Set(pl.selected) : new Set<string>()
        if (!e.shiftKey) setSelection([])
        return start({ kind: 'rubber', x0: x, y0: y, x1: x, y1: y, base })
      }
      default: {
        // draw / paint
        if (hit) {
          // automation editing inside the clip body
          if (hit.clip.kind === 'automation' && hit.zone === 'body' && hit.th >= 40) {
            const d = autoDrag(hit, x, y, e.altKey, grid)
            if (d) return start(d)
          }
          if (hit.zone === 'left' || hit.zone === 'right') {
            const ids = pl.selected.has(hit.clip.id) ? new Set(pl.selected) : withGroups(clips, [hit.clip.id])
            return start(resizeDrag(hit, clips, ids, tick))
          }
          // clicking a clip makes its source the current one (FL)
          selectSource({ kind: hit.clip.kind, ref: hit.clip.ref })
          const ids = pl.selected.has(hit.clip.id) ? new Set(pl.selected) : withGroups(clips, [hit.clip.id])
          return start(moveDrag(hit.clip, clips, ids, tick, track, e.shiftKey))
        }
        if (pl.selected.size) setSelection([])
        const src = currentSource()
        if (!src) return
        const c = makeClip(p, src, track, snapFloor(tick, grid))
        if (tool === 'paint') return start({ kind: 'paint', before: clips, proto: c, added: [c], preview: [...clips, c] })
        return start({ kind: 'move', before: clips, moving: [c], add: true, anchor: c, downTick: tick, downTrack: track, label: 'Add clip', preview: [...clips, c] })
      }
    }
  }

  const moveDrag = (anchor: Clip, clips: Clip[], ids: Set<string>, tick: number, track: number, clone: boolean): Drag => {
    const orig = clips.filter((c) => ids.has(c.id))
    if (clone) {
      const copies = cloneShifted(orig, 0, 0, uid)
      const a = copies[orig.findIndex((c) => c.id === anchor.id)] ?? copies[0]
      if (getPl().selected.has(anchor.id)) setSelection(copies.map((c) => c.id))
      return { kind: 'move', before: clips, moving: copies, add: true, anchor: a, downTick: tick, downTrack: track, label: 'Clone clips', preview: [...clips, ...copies] }
    }
    return { kind: 'move', before: clips, moving: orig, add: false, anchor, downTick: tick, downTrack: track, label: orig.length > 1 ? 'Move clips' : 'Move clip', preview: clips }
  }

  const resizeDrag = (hit: Hit, clips: Clip[], ids: Set<string>, tick: number): Drag => ({
    kind: 'resize',
    side: hit.zone === 'left' ? 'left' : 'right',
    before: clips,
    ids,
    anchor: hit.clip,
    downTick: tick,
    preview: clips
  })

  const autoDrag = (hit: Hit, x: number, y: number, alt: boolean, grid: number): Drag | null => {
    const p = getProject()
    const a = p.automations.find((q) => q.id === hit.clip.ref)
    if (!a) return null
    const v = view()
    const hh = headerHeight(hit.th)
    const by = hit.y + hh
    const bh = hit.h - hh
    const m = autoMapper(v, hit.clip, by, bh)
    const base = { kind: 'auto' as const, clip: hit.clip, autoId: a.id, before: a.points, downY: y, by, bh }
    const pi = hitPoint(a.points, m, x, y)
    if (pi >= 0) return { ...base, points: a.points, index: pi, mode: 'point', orig: 0 }
    const hi = hitHandle(a, m, x, y)
    if (hi > 0) return { ...base, points: a.points, index: hi, mode: 'tension', orig: a.points[hi].tension }
    const t = m.fromX(x)
    if (alt) {
      const si = segmentAt(a.points, t)
      if (si > 0) return { ...base, points: a.points, index: si, mode: 'tension', orig: a.points[si].tension }
      return null
    }
    const absT = snapRound(t + hit.clip.start - hit.clip.offset, grid) - (hit.clip.start - hit.clip.offset)
    const r = addPoint(a.points, Math.max(0, absT), m.fromY(y))
    return { ...base, points: r.points, index: r.index, mode: 'point', orig: 0 }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    const { x, y, tick, track, v } = local(e)
    mouse.tick = tick
    mouse.track = track
    mouse.inside = true
    if (!d) {
      hover(e, x, y)
      return
    }
    const grid = gridSize(e.altKey)
    const p = getProject()
    switch (d.kind) {
      case 'pan':
        getPl().set({
          scrollTick: Math.max(0, d.scrollTick - (e.clientX - d.sx) / v.ppt),
          scrollY: Math.max(0, d.scrollY - (e.clientY - d.sy))
        })
        return
      case 'move': {
        const raw = tick - d.downTick
        let dTick = snapRound(d.anchor.start + raw, grid) - d.anchor.start
        let dTrack = track - d.downTrack
        ;({ dTick, dTrack } = clampMove(d.moving, dTick, dTrack, PLAYLIST_TRACKS))
        if (d.add) d.preview = [...d.before, ...d.moving.map((c) => ({ ...c, start: c.start + dTick, track: c.track + dTrack }))]
        else d.preview = moveClips(d.before, new Set(d.moving.map((c) => c.id)), dTick, dTrack)
        useUI.getState().setHint(`${clipLabel(p, d.anchor)} @ ${formatPos(d.anchor.start + dTick, barTicks(p))}`)
        break
      }
      case 'resize': {
        const raw = tick - d.downTick
        const { stretch, zeroCross } = getPl()
        // Stretch focus: audio clip edges time-stretch the audio; Zero-cross: trims land on zero crossings
        const zc = (c: Clip, t: number) => (zeroCross && c.kind === 'audio' && !e.altKey ? zeroCrossTick(p, c, t, getBuffer(c.ref)) : t)
        if (d.side === 'right') {
          const end0 = d.anchor.start + d.anchor.length
          const dEnd = snapRound(end0 + raw, grid) - end0
          d.preview = d.before.map((c) => {
            if (!d.ids.has(c.id)) return c
            const end = c.start + c.length + dEnd
            if (stretch && c.kind === 'audio') return stretchClip(c, c.start, end)
            return resizeRight(c, zc(c, end), clipMaxLen(p, c))
          })
          const a = d.preview.find((c) => c.id === d.anchor.id)
          if (a) useUI.getState().setHint(`Length: ${(a.length / barTicks(p)).toFixed(2)} bars${a.stretch && Math.abs(a.stretch - 1) > 1e-4 ? ` — stretched ${a.stretch.toFixed(3)}x` : ''}`)
        } else {
          const dS = snapRound(d.anchor.start + raw, grid) - d.anchor.start
          d.preview = d.before.map((c) => {
            if (!d.ids.has(c.id)) return c
            if (stretch && c.kind === 'audio') return stretchClip(c, c.start + dS, c.start + c.length)
            return trimLeft(c, zc(c, c.start + dS), clipWrap(p, c))
          })
          const a = d.preview.find((c) => c.id === d.anchor.id)
          if (a?.stretch && Math.abs(a.stretch - 1) > 1e-4) useUI.getState().setHint(`Stretched ${a.stretch.toFixed(3)}x`)
        }
        break
      }
      case 'slip': {
        const dT = snapRound(tick - d.downTick, grid)
        d.preview = d.before.map((c) => {
          if (!d.ids.has(c.id)) return c
          const maxOff = c.kind === 'audio' ? Math.max(0, sourceLength(p, c) - 6) : Infinity
          return slipClip(c, dT, c.offset, clipWrap(p, c), maxOff)
        })
        break
      }
      case 'delete': {
        if (d.downX !== undefined && Math.hypot(x - d.downX, y - (d.downY ?? y)) > 4) d.moved = true
        const h = hitAt(x, y, d.preview)
        if (h && !d.removed.has(h.clip.id)) {
          for (const id of withGroups(d.before, [h.clip.id])) d.removed.add(id)
          d.preview = d.before.filter((c) => !d.removed.has(c.id))
        } else return
        break
      }
      case 'mute': {
        const h = hitAt(x, y, d.preview)
        if (h && !d.touched.has(h.clip.id)) {
          for (const id of withGroups(d.before, [h.clip.id])) d.touched.add(id)
          d.preview = d.before.map((c) => (d.touched.has(c.id) ? { ...c, muted: d.to } : c))
        } else return
        break
      }
      case 'paint': {
        const n = Math.max(0, Math.floor((tick - d.proto.start) / d.proto.length))
        if (n + 1 === d.added.length) return
        if (n + 1 < d.added.length) d.added = d.added.slice(0, n + 1)
        else d.added = [...d.added, ...paintRepeat({ ...d.proto, start: d.added[d.added.length - 1].start }, d.proto.start + n * d.proto.length, uid)]
        d.preview = [...d.before, ...d.added]
        break
      }
      case 'rubber': {
        d.x1 = x
        d.y1 = y
        const off = offsetsRef.current
        const tr0 = trackAtY(off, Math.min(d.y0, y) + v.scrollY)
        const tr1 = trackAtY(off, Math.max(d.y0, y) + v.scrollY)
        const inRect = clipsInRect(p.playlist.clips, xToTick(v, d.x0), xToTick(v, x), tr0, tr1)
        setSelection([...d.base, ...inRect.map((c) => c.id)])
        break
      }
      case 'slice':
        // follows the pointer (angled cuts across tracks); Shift keeps the line straight
        d.cy1 = y + v.scrollY
        if (d.follow) {
          d.t0 = d.t1 = snapRound(tick, grid)
          break
        }
        d.vertical = e.shiftKey
        d.t1 = d.vertical ? d.t0 : snapRound(tick, grid)
        break
      case 'zoomRect':
        d.x1 = x
        d.moved = d.moved || Math.abs(d.x1 - d.x0) > 4
        break
      case 'scrub':
        transport.seek(Math.max(0, tick))
        return
      case 'fade': {
        const c = d.clip
        let next: Clip
        if (d.zone === 'fadeIn') next = { ...c, fadeIn: Math.round(Math.max(0, Math.min(c.length - (c.fadeOut ?? 0), tick - c.start))) }
        else if (d.zone === 'fadeOut') next = { ...c, fadeOut: Math.round(Math.max(0, Math.min(c.length - (c.fadeIn ?? 0), c.start + c.length - tick))) }
        else {
          const key = d.zone === 'fadeInCurve' ? 'fadeInTension' : 'fadeOutTension'
          next = { ...c, [key]: Math.max(-1, Math.min(1, (c[key] ?? 0) - (y - d.downY) / 70)) }
        }
        d.preview = d.before.map((x) => (x.id === c.id ? next : x))
        const tps = (p.tempo * PPQ) / 60
        const ms = (t: number | undefined) => `${Math.round(((t ?? 0) / tps) * 1000)} ms`
        if (d.zone === 'fadeIn') useUI.getState().setHint(`Fade in: ${ms(next.fadeIn)}`)
        else if (d.zone === 'fadeOut') useUI.getState().setHint(`Fade out: ${ms(next.fadeOut)}`)
        else useUI.getState().setHint(`Fade curve: ${Math.round(((d.zone === 'fadeInCurve' ? next.fadeInTension : next.fadeOutTension) ?? 0) * 100)}%`)
        break
      }
      case 'auto': {
        const m = autoMapper(v, d.clip, d.by, d.bh)
        if (d.mode === 'point') {
          const origin = d.clip.start - d.clip.offset
          const t = snapRound(m.fromX(x) + origin, grid) - origin
          d.points = movePoint(d.points, d.index, t, m.fromY(y))
          useUI.getState().setHint(`Value: ${Math.round(d.points[d.index].v * 100)}%`)
        } else {
          const tension = tensionFromDrag(d.orig, y - d.downY, d.bh, d.points[d.index - 1], d.points[d.index])
          d.points = setTension(d.points, d.index, tension)
          useUI.getState().setHint(`Tension: ${Math.round(tension * 100)}%`)
        }
        break
      }
    }
    requestPaint()
  }

  const onPointerUp = (e: React.PointerEvent) => {
    window.clearTimeout(holdTimer.current)
    const d = drag.current
    drag.current = null
    if (!d) return
    const cv = canvasRef.current
    if (cv?.hasPointerCapture(e.pointerId)) cv.releasePointerCapture(e.pointerId)
    const { x, y, track, v } = local(e)
    const p = getProject()
    switch (d.kind) {
      case 'move':
        commitClips(d.label, d.before, d.preview)
        break
      case 'resize':
        commitClips(
          getPl().stretch && d.preview.some((c) => d.ids.has(c.id) && c.kind === 'audio') ? 'Stretch clips' : d.side === 'right' ? 'Resize clips' : 'Trim clips',
          d.before,
          d.preview
        )
        break
      case 'slip':
        commitClips('Slip clips', d.before, d.preview)
        break
      case 'delete':
        if (d.removed.size) deleteClips(d.removed, d.removed.size > 1 ? 'Delete clips' : 'Delete clip')
        break
      case 'mute':
        commitClips(d.to ? 'Mute clips' : 'Unmute clips', d.before, d.preview)
        break
      case 'paint':
        commitClips('Paint clips', d.before, d.preview)
        break
      case 'slice': {
        const off = offsetsRef.current
        const tr0 = trackAtY(off, d.cy0)
        const tr1 = trackAtY(off, d.cy1)
        const lo = Math.min(tr0, tr1)
        const hi = Math.max(tr0, tr1)
        const g = gridSize(e.altKey)
        // where the line crosses each track's middle (clamped to the line's ends)
        const cutAt = (t: number): number => {
          if (d.t0 === d.t1 || d.cy0 === d.cy1) return d.t0
          const mid = Math.min(Math.max((off[t] + off[t + 1]) / 2, Math.min(d.cy0, d.cy1)), Math.max(d.cy0, d.cy1))
          return snapRound(d.t0 + ((d.t1 - d.t0) * (mid - d.cy0)) / (d.cy1 - d.cy0), g)
        }
        const zc = getPl().zeroCross ? (c: Clip, t: number) => zeroCrossTick(p, c, t, getBuffer(c.ref)) : undefined
        const tracks = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
        commitClips('Slice clips', p.playlist.clips, sliceTracks(p.playlist.clips, tracks, cutAt, uid, zc))
        if (d.temp && cv) cv.style.cursor = ''
        break
      }
      case 'zoomRect':
        if (d.moved) {
          const t0 = xToTick(v, Math.min(d.x0, d.x1))
          const t1 = xToTick(v, Math.max(d.x0, d.x1))
          const ppt = Math.min(2.5, size.current.w / Math.max(24, t1 - t0))
          getPl().set({ ppt, scrollTick: Math.max(0, t0) })
        } else getPl().set(zoomAround(v, x, 2))
        break
      case 'scrub':
        transport.stop()
        break
      case 'fade':
        commitClips(d.zone === 'fadeIn' ? 'Fade in' : d.zone === 'fadeOut' ? 'Fade out' : 'Fade curve', d.before, d.preview)
        break
      case 'rubber':
        if (d.time) {
          const g = gridSize(e.altKey)
          const a = snapRound(xToTick(v, Math.min(d.x0, d.x1)), g)
          const b = snapRound(xToTick(v, Math.max(d.x0, d.x1)), g)
          setTimeSelection(Math.abs(d.x1 - d.x0) > 4 && b > a ? { start: Math.max(0, a), end: b } : null)
        }
        break
      case 'auto':
        if (d.points !== d.before) setAutomationPoints(d.autoId, d.points, d.mode === 'tension' ? 'Automation tension' : 'Edit automation')
        break
      default:
        break
    }
    void y
    requestPaint()
  }

  const hover = (e: React.PointerEvent, x: number, y: number) => {
    const cv = canvasRef.current!
    const p = getProject()
    const tool = useUI.getState().playlistTool
    const hit = hitAt(x, y, p.playlist.clips)
    let cursor = TOOL_CURSOR[tool] ?? 'default'
    if (hit) {
      const editing = tool === 'draw' || tool === 'paint' || tool === 'select'
      if (editing && isFadeZone(hit.zone)) {
        // Fade handles get their own cursor so they aren't mistaken for the clip's resize edges (ew-resize).
        cursor = hit.zone === 'fadeIn' || hit.zone === 'fadeOut' ? 'grab' : 'ns-resize'
        useUI.getState().setHint(
          hit.zone === 'fadeIn' || hit.zone === 'fadeOut'
            ? `Drag to ${hit.zone === 'fadeIn' ? 'fade in' : 'fade out'} (overlapping audio clips crossfade automatically)`
            : 'Drag up / down to bend the fade curve · double-click to reset'
        )
        if (cv.style.cursor !== cursor) cv.style.cursor = cursor
        return
      }
      if (editing && (hit.zone === 'left' || hit.zone === 'right')) cursor = 'ew-resize'
      else if (hit.zone === 'header' && x - Math.max(hit.x, 0) < 12) cursor = 'context-menu'
      else if (tool === 'draw' || tool === 'paint') cursor = hit.clip.kind === 'automation' && hit.zone === 'body' && hit.th >= 40 ? 'crosshair' : 'move'
      const bar = barTicks(p)
      useUI.getState().setHint(`${clipLabel(p, hit.clip)} — ${formatPos(hit.clip.start, bar)} — ${(hit.clip.length / bar).toFixed(2)} bars${hit.clip.muted ? ' (muted)' : ''}`)
    } else {
      useUI.getState().setHint(`Playlist — ${formatPos(Math.max(0, local(e).tick), barTicks(p))} — Track ${local(e).track + 1}`)
    }
    if (cv.style.cursor !== cursor) cv.style.cursor = cursor
  }

  const onDoubleClick = (e: React.MouseEvent) => {
    const { x, y } = local(e)
    const hit = hitAt(x, y, getProject().playlist.clips)
    if (!hit) return
    if (hit.zone === 'fadeInCurve' || hit.zone === 'fadeOutCurve') {
      const clips = getProject().playlist.clips
      const key = hit.zone === 'fadeInCurve' ? 'fadeInTension' : 'fadeOutTension'
      commitClips('Reset fade curve', clips, clips.map((c) => (c.id === hit.clip.id ? { ...c, [key]: 0 } : c)))
      return
    }
    if (hit.clip.kind === 'pattern') openPatternEditor(hit.clip.ref)
  }

  return (
    <div
      ref={wrapRef}
      className="relative h-full w-full overflow-hidden"
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(e) => {
        const { tick, track } = local(e)
        void handleGridDrop(e, Math.max(0, snapFloor(tick, gridSize(false))), track)
      }}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
        onPointerLeave={() => (mouse.inside = false)}
      />
      <canvas ref={overlayRef} className="pointer-events-none absolute inset-0" />
    </div>
  )
}
