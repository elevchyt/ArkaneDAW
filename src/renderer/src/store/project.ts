import { create } from 'zustand'
import { enablePatches, produceWithPatches, applyPatches, type Patch } from 'immer'
import type { Project } from './types'
import { makeEmptyProject } from './factory'
import { growPatternClips } from './patternClips'
import { applyOps, compact, diffProject, type Op } from '../collab/ops'

enablePatches()

interface HistoryEntry {
  label: string
  patches: Patch[]
  inverse: Patch[]
  /**
   * Made during a live session: the same edit by item id instead of by position (patches). Undo then takes back
   * only what you did, wherever others have moved things in the meantime.
   */
  ops?: { redo: Op[]; undo: Op[] }
  coalesceKey?: string
  time: number
}

const opsBetween = (a: Project, b: Project): { redo: Op[]; undo: Op[] } => ({ redo: diffProject(a, b), undo: diffProject(b, a) })

interface ProjectState {
  project: Project
  filePath: string | null
  dirty: boolean
  past: HistoryEntry[]
  future: HistoryEntry[]
  /** A live collaboration session is on (see setShared). */
  shared: boolean
  /** Counts load / reset: tells "another project was opened" from an edit. */
  loads: number
  /** Undoable edit. Edits sharing a coalesceKey within 1.5 s merge into one history step (knob drags). */
  edit: (label: string, recipe: (draft: Project) => void, opts?: { coalesceKey?: string; undoable?: boolean }) => void
  undo: () => void
  redo: () => void
  /** Jump to a history position (FL's "History" menu). */
  undoTo: (index: number) => void
  load: (project: Project, filePath?: string | null) => void
  reset: () => void
  markSaved: (filePath: string) => void
  /** Switches the undo history to id-based steps while others edit the same project. */
  setShared: (on: boolean) => void
}

const MAX_HISTORY = 200

export const useProject = create<ProjectState>((set, get) => ({
  project: makeEmptyProject(),
  filePath: null,
  dirty: false,
  past: [],
  future: [],
  shared: false,
  loads: 0,

  edit(label, recipe, opts) {
    const { project, past, shared } = get()
    let [next, patches, inverse] = produceWithPatches(project, recipe)
    if (patches.length === 0) return
    // a pattern that got longer drags its full-length playlist clips along (same history step)
    const grow = growPatternClips(project, next)
    if (grow) {
      const [n2, p2, i2] = produceWithPatches(next, grow)
      next = n2
      patches = [...patches, ...p2]
      inverse = [...i2, ...inverse]
    }
    if (opts?.undoable === false) {
      set({ project: next, dirty: true })
      return
    }
    const ops = shared ? opsBetween(project, next) : undefined
    const now = performance.now()
    const last = past[past.length - 1]
    if (opts?.coalesceKey && last && last.coalesceKey === opts.coalesceKey && now - last.time < 1500) {
      const merged: HistoryEntry = {
        ...last,
        patches: [...last.patches, ...patches],
        inverse: [...inverse, ...last.inverse],
        ops: ops && last.ops && { redo: compact([...last.ops.redo, ...ops.redo]), undo: compact([...ops.undo, ...last.ops.undo]) },
        time: now
      }
      set({ project: next, past: [...past.slice(0, -1), merged], future: [], dirty: true })
      return
    }
    const entry: HistoryEntry = { label, patches, inverse, ops, coalesceKey: opts?.coalesceKey, time: now }
    const nextPast = past.length >= MAX_HISTORY ? [...past.slice(1), entry] : [...past, entry]
    set({ project: next, past: nextPast, future: [], dirty: true })
  },

  undo() {
    const { past, future, project } = get()
    const entry = past[past.length - 1]
    if (!entry) return
    set({ project: entry.ops ? applyOps(project, entry.ops.undo) : applyPatches(project, entry.inverse), past: past.slice(0, -1), future: [entry, ...future], dirty: true })
  },

  redo() {
    const { past, future, project } = get()
    const entry = future[0]
    if (!entry) return
    set({ project: entry.ops ? applyOps(project, entry.ops.redo) : applyPatches(project, entry.patches), past: [...past, entry], future: future.slice(1), dirty: true })
  },

  undoTo(index) {
    // index = number of entries that should remain in `past`
    let s = get()
    while (s.past.length > index) {
      s.undo()
      s = get()
    }
    while (s.past.length < index && s.future.length) {
      s.redo()
      s = get()
    }
  },

  load(project, filePath = null) {
    set({ project, filePath, dirty: false, past: [], future: [], loads: get().loads + 1 })
  },

  reset() {
    set({ project: makeEmptyProject(), filePath: null, dirty: false, past: [], future: [], loads: get().loads + 1 })
  },

  markSaved(filePath) {
    set({ filePath, dirty: false })
  },

  setShared(on) {
    if (on === get().shared) return
    if (!on) return set({ shared: false })
    // steps made before the session: replay them once to learn which items they touched
    const { project, past, future } = get()
    const back: HistoryEntry[] = []
    let at = project
    for (const e of [...past].reverse()) {
      const before = e.ops ? applyOps(at, e.ops.undo) : applyPatches(at, e.inverse)
      back.unshift(e.ops ? e : { ...e, ops: opsBetween(before, at) })
      at = before
    }
    at = project
    const ahead = future.map((e) => {
      const after = e.ops ? applyOps(at, e.ops.redo) : applyPatches(at, e.patches)
      const entry = e.ops ? e : { ...e, ops: opsBetween(at, after) }
      at = after
      return entry
    })
    set({ shared: true, past: back, future: ahead })
  }
}))

/** Shorthand for non-React code. */
export const getProject = (): Project => useProject.getState().project
export const editProject = (
  label: string,
  recipe: (draft: Project) => void,
  opts?: { coalesceKey?: string; undoable?: boolean }
): void => useProject.getState().edit(label, recipe, opts)
