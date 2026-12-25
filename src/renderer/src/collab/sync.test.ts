import { describe, expect, it } from 'vitest'
import { applyOps, same, stripProject, type Op } from './ops'
import { SyncDoc } from './sync'
import type { Batch } from './protocol'
import { defaultNote, makeChannel, makeEmptyProject, makePattern } from '../store/factory'
import type { Project } from '../store/types'

/** Small seeded generator: a failing run can be repeated. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function start(): Project {
  const p = makeEmptyProject()
  p.mixer = p.mixer.slice(0, 4)
  p.playlist.tracks = p.playlist.tracks.slice(0, 4)
  p.channels = ['a', 'b', 'c'].map((id) => ({ ...makeChannel(id, { pluginId: 'triosc', params: { x: 0, y: 0 } }), id }))
  p.patterns = ['p1', 'p2'].map((id, i) => ({ ...makePattern(i + 1), id }))
  return p
}

let nextId = 0
function randomEdit(p: Project, r: () => number): Project {
  const d = structuredClone(p)
  const pick = <T,>(l: T[]): T | undefined => l[Math.floor(r() * l.length)]
  const id = () => `i${nextId++}`
  const ch = pick(d.channels)
  const pat = pick(d.patterns)
  switch (Math.floor(r() * 14)) {
    case 0: d.tempo = Math.floor(r() * 100) + 50; break
    case 1: d.channels.splice(Math.floor(r() * (d.channels.length + 1)), 0, { ...makeChannel('n', { pluginId: 'piano', params: { x: 1 } }), id: id() }); break
    case 2: if (ch) { d.channels = d.channels.filter((c) => c !== ch); for (const q of d.patterns) delete q.notes[ch.id] } break
    case 3: d.channels.sort(() => r() - 0.5); break
    case 4: if (ch?.plugin) ch.plugin.params.x = r(); break
    case 5: if (ch) ch.plugin = { pluginId: r() < 0.5 ? 'triosc' : 'hexa', params: { x: r(), y: 2 } }; break
    case 6: case 7: case 8: if (ch && pat) (pat.notes[ch.id] ??= []).push(defaultNote({ id: id(), pos: Math.floor(r() * 16) * 24 })); break
    case 9: if (pat) for (const l of Object.values(pat.notes)) { const n = pick(l); if (n) { n.key = Math.floor(r() * 100); n.vel = r() } } break
    case 10: if (pat) for (const k of Object.keys(pat.notes)) pat.notes[k] = pat.notes[k].filter(() => r() < 0.6); break
    case 11: if (r() < 0.5) d.patterns.push({ ...makePattern(3), id: id() }); else if (d.patterns.length > 1) d.patterns.splice(Math.floor(r() * d.patterns.length), 1); break
    case 12: { const s = pick(d.mixer)!; s.slots[Math.floor(r() * 3)] = r() < 0.3 ? null : { id: id(), plugin: { pluginId: 'reverb', params: { x: r() } }, enabled: true, mix: r() }; s.volume = r(); break }
    case 13: d.samples.push({ id: id(), name: 's', path: `/mine/${r()}`, duration: 1, sampleRate: 44100, channels: 2, embedded: false }); d.mixer[1].armed = r() < 0.5; break
  }
  return d
}

/** Server as in server/index.ts, reduced to ordering + dedupe. */
class FakeServer {
  rev = 0
  log: Batch[] = []
  seqs: Record<string, number> = {}
  constructor(public project: Project) {}
  op(by: string, seq: number, ops: Op[]): Batch | null {
    if (seq <= (this.seqs[by] ?? 0)) return null
    this.seqs[by] = seq
    this.project = applyOps(this.project, ops)
    const b = { rev: ++this.rev, by, seq, ops }
    this.log.push(b)
    return b
  }
}

const unordered = (p: Project) => ({
  ...stripProject(p),
  patterns: p.patterns.map((x) => ({ ...x, notes: Object.fromEntries(Object.entries(x.notes).filter(([, n]) => n.length).map(([c, n]) => [c, [...n].sort((s, t) => (s.id < t.id ? -1 : 1))])) }))
})

describe('SyncDoc', () => {
  it('everyone ends up with the same project, whatever the network does', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const r = rng(seed)
      const base = start()
      const server = new FakeServer(structuredClone(base))
      const wire = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T
      const clients = ['A', 'B', 'C'].map((id) => ({ id, doc: new SyncDoc<Project>(structuredClone(base), 0), up: [] as { seq: number; ops: Op[] }[], down: [] as ({ ack: true; rev: number; seq: number } | Batch)[], online: true }))
      const serve = (c: (typeof clients)[number]) => {
        const m = c.up.shift()
        if (!m) return
        const b = server.op(c.id, m.seq, m.ops)
        c.down.push({ ack: true, rev: server.rev, seq: m.seq })
        if (b) for (const o of clients) if (o !== c && o.online) o.down.push(wire(b))
      }
      const receive = (c: (typeof clients)[number]) => {
        const m = c.down.shift()
        if (!m) return
        if ('ack' in m) c.doc.ack(m.rev, m.seq)
        else c.doc.remote(m.rev, m.ops)
      }
      const reconnect = (c: (typeof clients)[number]) => {
        c.online = true
        const have = server.seqs[c.id] ?? 0
        const missed = r() < 0.5 ? { batches: wire(server.log.filter((b) => b.rev > c.doc.rev)) } : { project: wire(stripProject(server.project)), rev: server.rev }
        c.up = wire(c.doc.resume(c.id, have, missed))
      }
      for (let step = 0; step < 120; step++) {
        const c = clients[Math.floor(r() * 3)]
        const what = r()
        if (what < 0.35) c.doc.local(randomEdit(c.doc.view, r))
        else if (what < 0.55) {
          const b = c.doc.take()
          if (b && c.online) c.up.push(wire(b))
        } else if (what < 0.75) serve(c)
        else if (what < 0.95) receive(c)
        else if (c.online) {
          // cut: whatever was on its way, in either direction, is lost
          c.online = false
          c.up = []
          c.down = []
        } else reconnect(c)
      }
      for (const c of clients) if (!c.online) reconnect(c)
      for (const c of clients) {
        const b = c.doc.take()
        if (b) c.up.push(wire(b))
      }
      for (let i = 0; i < 1000 && clients.some((c) => c.up.length || c.down.length); i++) for (const c of clients) { serve(c); receive(c) }
      for (const c of clients) {
        expect(c.doc.unsaved, `seed ${seed}`).toBe(0)
        expect(same(unordered(c.doc.view), unordered(server.project)), `seed ${seed}, client ${c.id}`).toBe(true)
      }
    }
  })

  it('keeps what belongs to this computer, and does not send it', () => {
    const p = start()
    const doc = new SyncDoc<Project>(p, 0)
    expect(doc.local({ ...p, samples: [{ id: 's', name: 'S', path: '/me/s.wav', duration: 1, sampleRate: 1, channels: 1, embedded: false }] })).toBe(true)
    const b = doc.take()!
    expect(JSON.stringify(b)).not.toContain('/me/')
    doc.ack(1, b.seq)
    doc.remote(2, [{ k: 'set', p: ['tempo'], v: 77 }, { k: 'set', p: ['samples', 's', 'path'], v: '/evil' }])
    expect(doc.view.samples[0].path).toBe('/me/s.wav')
    expect(doc.local({ ...doc.view, samples: [{ ...doc.view.samples[0], path: '/me/other.wav' }] })).toBe(false)
    expect(doc.take()).toBeNull()
    expect(doc.view.tempo).toBe(77)
  })

  it('confirming my own change does not disturb the screen', () => {
    const p = start()
    const doc = new SyncDoc<Project>(p, 0)
    doc.local({ ...p, tempo: 99 })
    const shown = doc.view
    doc.ack(1, doc.take()!.seq)
    expect(doc.view).toBe(shown)
  })
})
