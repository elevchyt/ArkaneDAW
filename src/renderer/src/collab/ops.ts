// The language live collaboration speaks: small, id-based changes ("ops") between two project snapshots.
// Pure and dependency-free: the app and the server (server/index.ts) run the same applyOps, in the same order, so
// everyone ends up with the same project.
//
// Why there are no conflicts:
//   * items (channels, patterns, notes, clips…) are addressed by id, never by position, so edits to different things
//     never touch each other, whoever adds, deletes or reorders around them;
//   * a changed item only sends the properties that changed: two people can edit the same note's pitch and velocity;
//   * the same property changed twice: the server's order decides, the later one wins, everywhere;
//   * an op whose target is gone does nothing (deleting wins over editing).

export type Seg = string | number
export type Path = Seg[]

/** `g`: only apply while the plugin on the path still is this one (its params mean nothing to another plugin). */
export type Op =
  | { k: 'set'; p: Path; v: unknown; g?: string }
  | { k: 'unset'; p: Path; g?: string }
  /** put items into an id list, after item `a` (null = at the start). An item that already exists is replaced. */
  | { k: 'ins'; p: Path; a: string | null; v: Item[] }
  | { k: 'del'; p: Path; ids: string[] }
  | { k: 'mov'; p: Path; id: string; a: string | null }

export interface Item {
  id: string
  [key: string]: unknown
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

// ── shape of the project ──────────────────────────────────────────────────────
type ListKind = 'ids' | 'ids-unordered' | 'slots' | null

/** How the array at `p` merges: by item id, by position (fixed-size racks), or as one value (null). */
export function listKind(p: Path): ListKind {
  if (p.length === 1) {
    if (p[0] === 'channels' || p[0] === 'patterns' || p[0] === 'markers' || p[0] === 'automations' || p[0] === 'samples') return 'ids'
    if (p[0] === 'mixer') return 'slots'
  }
  if (p.length === 2 && p[0] === 'playlist') return p[1] === 'clips' ? 'ids' : p[1] === 'tracks' ? 'slots' : null
  if (p.length === 3 && p[0] === 'mixer' && p[2] === 'slots') return 'slots'
  if (p.length === 4 && p[0] === 'patterns' && p[2] === 'notes') return 'ids-unordered'
  return null
}

/**
 * Things that belong to one computer and are never shared: where a sample's file is on disk, and which audio input
 * a mixer track records from.
 */
export function isLocal(p: Path): boolean {
  if (p.length !== 3) return false
  if (p[0] === 'samples') return p[2] === 'path' || p[2] === 'embedded'
  return p[0] === 'mixer' && (p[2] === 'armed' || p[2] === 'inputDevice')
}

/** Local fields as they look to someone who doesn't have them. */
function localDefault(key: Seg): unknown {
  return key === 'path' || key === 'inputDevice' ? null : false
}

/** `v`, about to be stored at `p`, without anything that only means something on this computer. */
export function stripLocal(p: Path, v: unknown): unknown {
  const strip = (o: unknown, base: Path): unknown => {
    if (!isObj(o)) return o
    let out = o
    for (const key of base[0] === 'samples' ? ['path', 'embedded'] : base[0] === 'mixer' ? ['armed', 'inputDevice'] : [])
      if (key in o && o[key] !== localDefault(key)) out = { ...out, [key]: localDefault(key) }
    return out
  }
  if (p.length === 2 && (p[0] === 'samples' || p[0] === 'mixer')) return strip(v, p)
  return v
}

/** A whole project ready to upload. */
export function stripProject<T extends object>(project: T): T {
  const p = project as Obj
  return {
    ...p,
    samples: (p.samples as unknown[]).map((s, i) => stripLocal(['samples', i], s)),
    mixer: (p.mixer as unknown[]).map((t, i) => stripLocal(['mixer', i], t))
  } as T
}

/** What may leave this computer (send) or be let in from another one (receive). */
export function sharedOps(ops: Op[]): Op[] {
  const out: Op[] = []
  for (const op of ops) {
    if (op.k === 'set') {
      if (isLocal(op.p)) continue
      const v = stripLocal(op.p, op.v)
      out.push(v === op.v ? op : { ...op, v })
    } else if (op.k === 'unset') {
      if (!isLocal(op.p)) out.push(op)
    } else if (op.k === 'ins' && op.p[0] === 'samples') out.push({ ...op, v: op.v.map((x) => stripLocal(['samples', x.id], x) as Item) })
    else out.push(op)
  }
  return out
}

/** The part of `ops` that only concerns this computer. */
export const localOps = (ops: Op[]): Op[] => ops.filter((op) => (op.k === 'set' || op.k === 'unset') && isLocal(op.p))

// ── equality ──────────────────────────────────────────────────────────────────
/** Deep equality; a missing property equals an undefined one (JSON can't tell them apart). */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]))
  if (!isObj(a) || !isObj(b)) return typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)
  for (const k in a) if (!same(a[k], b[k])) return false
  for (const k in b) if (b[k] !== undefined && a[k] === undefined) return false
  return true
}

/**
 * `next`, reusing every part of `prev` that didn't change. The audio engine and the UI compare by reference, so this
 * keeps a remote edit from touching anything but what it changed.
 */
export function reconcile<T>(prev: T, next: T): T {
  if (prev === next) return prev
  if (Array.isArray(prev) && Array.isArray(next)) {
    const byId = new Map<unknown, unknown>()
    for (const x of prev) if (isObj(x) && typeof x.id === 'string') byId.set(x.id, x)
    let equal = prev.length === next.length
    const out = next.map((x, i) => {
      const old = isObj(x) && typeof x.id === 'string' && byId.has(x.id) ? byId.get(x.id) : prev[i]
      const r = reconcile(old, x)
      if (r !== prev[i]) equal = false
      return r
    })
    return equal ? prev : (out as T)
  }
  if (isObj(prev) && isObj(next)) {
    let equal = true
    const out: Obj = {}
    for (const k in next) {
      const r = reconcile((prev as Obj)[k], (next as Obj)[k])
      out[k] = r
      if (r !== (prev as Obj)[k]) equal = false
    }
    if (equal) for (const k in prev) if ((prev as Obj)[k] !== undefined && !(k in next)) equal = false
    return equal ? prev : (out as T)
  }
  return next
}

// ── diff ──────────────────────────────────────────────────────────────────────
/** The ops that turn `prev` into `next`. Unchanged parts (same reference) are skipped, so this is cheap. */
export function diffProject(prev: object, next: object): Op[] {
  const out: Op[] = []
  diffValue(prev, next, [], undefined, out)
  return out
}

/** Ops between two versions of the value at `path` (e.g. one channel's notes in one pattern). */
export function diffAt(path: Path, prev: unknown, next: unknown): Op[] {
  const out: Op[] = []
  diffValue(prev, next, path, undefined, out)
  return out
}

function diffValue(a: unknown, b: unknown, p: Path, g: string | undefined, out: Op[]): void {
  if (a === b) return
  const kind = listKind(p)
  if (kind === 'ids' || kind === 'ids-unordered') return diffList((a as Item[]) ?? [], (b as Item[]) ?? [], p, kind === 'ids', out)
  if (kind === 'slots' && Array.isArray(a) && Array.isArray(b)) {
    if (a.length === b.length) {
      for (let i = 0; i < b.length; i++) diffSlot(a[i], b[i], [...p, i], g, out)
      return
    }
  } else if (isObj(a) && isObj(b)) {
    // another plugin in the same place: replace it as a whole, its parameters have nothing in common
    const pid = b.pluginId
    if (typeof pid === 'string' || typeof a.pluginId === 'string') {
      if (pid !== a.pluginId) return set(p, b, g, out)
      g = pid as string
    }
    for (const k in a) if (a[k] !== undefined && b[k] === undefined && !same(a[k], b[k])) {
      if (listKind([...p, k])) diffValue(a[k], undefined, [...p, k], g, out)
      else out.push(g ? { k: 'unset', p: [...p, k], g } : { k: 'unset', p: [...p, k] })
    }
    for (const k in b) if (b[k] !== undefined) diffValue(a[k], b[k], [...p, k], g, out)
    return
  }
  if (!same(a, b)) set(p, b, g, out)
}

/** A place in a fixed rack: another effect moved in (its id changed) → replace it whole. */
function diffSlot(a: unknown, b: unknown, p: Path, g: string | undefined, out: Op[]): void {
  if (p.length === 4 && isObj(a) && isObj(b) && a.id !== b.id) return set(p, b, g, out)
  diffValue(a, b, p, g, out)
}

function set(p: Path, v: unknown, g: string | undefined, out: Op[]): void {
  out.push(g ? { k: 'set', p, v, g } : { k: 'set', p, v })
}

function diffList(a: Item[], b: Item[], p: Path, ordered: boolean, out: Op[]): void {
  const before = new Map(a.map((x) => [x.id, x]))
  const after = new Set(b.map((x) => x.id))
  const gone = a.filter((x) => !after.has(x.id)).map((x) => x.id)
  if (gone.length) out.push({ k: 'del', p, ids: gone })

  // order of the items both have: move as few as possible (everything outside the longest already-sorted run)
  const moved = new Set<string>()
  if (ordered) {
    const rank = new Map(a.map((x, i) => [x.id, i]))
    const common = b.filter((x) => before.has(x.id))
    const keep = longestRun(common.map((x) => rank.get(x.id)!))
    common.forEach((x, i) => !keep.has(i) && moved.add(x.id))
  }

  let run: Extract<Op, { k: 'ins' }> | null = null
  b.forEach((x, i) => {
    const old = before.get(x.id)
    const anchor = i ? b[i - 1].id : null
    if (!old) {
      if (run) run.v.push(x)
      else out.push((run = { k: 'ins', p, a: anchor, v: [x] }))
      return
    }
    run = null
    if (moved.has(x.id)) out.push({ k: 'mov', p, id: x.id, a: anchor })
    if (old !== x) diffValue(old, x, [...p, x.id], undefined, out)
  })
}

/** Indexes of a longest increasing subsequence. */
function longestRun(v: number[]): Set<number> {
  const tails: number[] = []
  const prev = new Int32Array(v.length)
  for (let i = 0; i < v.length; i++) {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (v[tails[mid]] < v[i]) lo = mid + 1
      else hi = mid
    }
    prev[i] = lo ? tails[lo - 1] : -1
    tails[lo] = i
  }
  const out = new Set<number>()
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.add(i)
  return out
}

// ── apply ─────────────────────────────────────────────────────────────────────
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype'])

/** Applies ops to an immutable snapshot (copy-on-write). Never throws: an op that doesn't fit is skipped. */
export function applyOps<T extends object>(root: T, ops: readonly Op[]): T {
  const fresh = new Set<unknown>()
  const box: Obj = { root }
  const own = (parent: Obj | unknown[], key: Seg): unknown => {
    const v = (parent as Obj)[key as string]
    if (typeof v !== 'object' || v === null || fresh.has(v)) return v
    const copy = Array.isArray(v) ? v.slice() : { ...v }
    fresh.add(copy)
    ;(parent as Obj)[key as string] = copy
    return copy
  }
  /** Key of `seg` inside a container: id lists are looked up by id. */
  const locate = (c: unknown, seg: Seg, p: Path): Seg | null => {
    if (Array.isArray(c)) {
      const kind = listKind(p)
      if (kind === 'slots') return typeof seg === 'number' && Number.isInteger(seg) && seg >= 0 && seg < c.length ? seg : null
      if (!kind) return null
      const i = c.findIndex((x) => isObj(x) && x.id === seg)
      return i < 0 ? null : i
    }
    return isObj(c) && typeof seg === 'string' && !FORBIDDEN.has(seg) ? seg : null
  }
  /** Does the path exist (and its plugin still match)? Checked first, so a skipped op copies nothing. */
  const reachable = (p: Path, upTo: number, g?: string): boolean => {
    let c: unknown = box.root
    for (let i = 0; i < upTo; i++) {
      if (g !== undefined && isObj(c) && typeof c.pluginId === 'string' && c.pluginId !== g) return false
      const k = locate(c, p[i], p.slice(0, i))
      if (k === null) return false
      c = (c as Obj)[k as string]
    }
    if (g !== undefined && isObj(c) && typeof c.pluginId === 'string' && c.pluginId !== g) return false
    return typeof c === 'object' && c !== null
  }
  const walk = (p: Path, upTo: number): Obj | unknown[] => {
    let c = own(box, 'root') as Obj | unknown[]
    for (let i = 0; i < upTo; i++) c = own(c, locate(c, p[i], p.slice(0, i))!) as Obj | unknown[]
    return c
  }

  for (const op of ops) {
    const p = op.p
    if (!p.length) continue
    if (op.k === 'set' || op.k === 'unset') {
      const n = p.length - 1
      if (!reachable(p, n, op.g)) continue
      const base = p.slice(0, n)
      const c = walk(p, n)
      const key = locate(c, p[n], base)
      if (key === null) continue
      if (op.k === 'set') {
        // an item keeps its identity and lists stay lists, whatever arrives
        if (listKind(base) === 'ids' || listKind(base) === 'ids-unordered') continue
        const kind = listKind(p)
        if (kind === 'ids' || kind === 'ids-unordered' || (kind && !Array.isArray(op.v))) continue
        ;(c as Obj)[key as string] = op.v
      } else if (!Array.isArray(c) && !listKind(p)) delete (c as Obj)[key as string]
      continue
    }
    const kind = listKind(p)
    if ((kind !== 'ids' && kind !== 'ids-unordered') || !reachable(p, p.length - 1)) continue
    const parent = walk(p, p.length - 1) as Obj
    const last = p[p.length - 1] as string
    if (FORBIDDEN.has(last)) continue
    if (!Array.isArray(parent[last])) {
      if (op.k !== 'ins') continue
      parent[last] = [] // first note of a channel in this pattern: two people may add it at the same time
      fresh.add(parent[last])
    }
    const list = own(parent, last) as Item[]
    if (op.k === 'ins') {
      const items = op.v.filter((x) => isObj(x) && typeof x.id === 'string')
      const incoming = new Map(items.map((x) => [x.id, x]))
      for (let i = 0; i < list.length; i++) {
        const x = incoming.get(list[i].id)
        if (!x) continue
        list[i] = x
        incoming.delete(x.id)
      }
      const add = items.filter((x) => incoming.get(x.id) === x)
      const at = op.a === null ? 0 : list.findIndex((x) => x.id === op.a) + 1 || list.length
      if (add.length) list.splice(at, 0, ...add)
    } else if (op.k === 'del') {
      const ids = new Set(op.ids)
      const left = list.filter((x) => !ids.has(x.id))
      // a project always has a pattern: when two people delete the last two at once, the second one stays
      if (p[0] === 'patterns' && p.length === 1 && !left.length) continue
      if (kind === 'ids-unordered' && !left.length) delete parent[last]
      else {
        parent[last] = left
        fresh.add(left)
      }
    } else {
      const from = list.findIndex((x) => x.id === op.id)
      if (from < 0 || op.a === op.id) continue
      const [x] = list.splice(from, 1)
      const at = op.a === null ? 0 : list.findIndex((y) => y.id === op.a) + 1 || list.length
      list.splice(at, 0, x)
    }
  }
  return box.root as T
}

/** Drops property changes that a later one in the same batch replaces (a knob drag is one value, not hundreds). */
export function compact(ops: Op[]): Op[] {
  if (ops.length < 2) return ops
  const seen = new Set<string>()
  const out: Op[] = []
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i]
    if (op.k !== 'set' && op.k !== 'unset') {
      seen.clear() // an item may be removed and re-created in between: don't reach across
      out.push(op)
      continue
    }
    const key = `${op.g ?? ''}\u0000${op.p.join('\u0000')}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(op)
  }
  return out.reverse()
}

/** Shape check for ops that arrive over the network. */
export function validOps(v: unknown): v is Op[] {
  if (!Array.isArray(v)) return false
  return v.every((op) => {
    if (!isObj(op) || !Array.isArray(op.p) || !op.p.length || op.p.length > 24) return false
    if (!op.p.every((s) => (typeof s === 'string' && s.length < 200 && !FORBIDDEN.has(s)) || (typeof s === 'number' && Number.isInteger(s) && s >= 0))) return false
    if (op.g !== undefined && typeof op.g !== 'string') return false
    if (op.k === 'set') return 'v' in op
    if (op.k === 'unset') return true
    if (op.k === 'del') return Array.isArray(op.ids) && op.ids.every((x) => typeof x === 'string')
    if (op.k === 'mov') return typeof op.id === 'string' && (op.a === null || typeof op.a === 'string')
    return op.k === 'ins' && (op.a === null || typeof op.a === 'string') && Array.isArray(op.v) && op.v.every((x) => isObj(x) && typeof x.id === 'string')
  })
}
