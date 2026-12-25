import { describe, expect, it } from 'vitest'
import { applyOps, compact, diffAt, diffProject, reconcile, same, sharedOps, stripProject, validOps, type Op } from './ops'
import { defaultNote, makeChannel, makeEmptyProject, makePattern } from '../store/factory'
import { normalizeProject } from '../store/normalize'
import type { Clip, Project } from '../store/types'

const wire = (ops: Op[]): Op[] => JSON.parse(JSON.stringify(ops)) as Op[]
const edit = (p: Project, fn: (d: Project) => void): Project => {
  const d = structuredClone(p)
  fn(d)
  return d
}
const clip = (id: string, ref: string, start = 0): Clip => ({ id, kind: 'pattern', ref, track: 0, start, length: 384, offset: 0, muted: false })
function base(): Project {
  const p = makeEmptyProject()
  p.channels = ['a', 'b', 'c'].map((id) => ({ ...makeChannel(id, { pluginId: 'triosc', params: { cut: 1, res: 2 } }), id }))
  p.patterns = ['p1', 'p2'].map((id, i) => ({ ...makePattern(i + 1), id }))
  p.patterns[0].notes = { a: [defaultNote({ id: 'n1' }), defaultNote({ id: 'n2', pos: 24 })] }
  p.playlist.clips = [clip('k1', 'p1'), clip('k2', 'p2', 384)]
  return p
}
const byId = (p: Project): Project => ({
  ...p,
  patterns: p.patterns.map((x) => ({ ...x, notes: Object.fromEntries(Object.entries(x.notes).filter(([, n]) => n.length).map(([c, n]) => [c, [...n].sort((s, t) => (s.id < t.id ? -1 : 1))])) }))
})

describe('diff + apply', () => {
  const cases: Record<string, (d: Project) => void> = {
    tempo: (d) => void (d.tempo = 99),
    'move a note': (d) => void (d.patterns[0].notes.a[0].key = 72),
    'first note of a channel': (d) => void (d.patterns[1].notes.b = [defaultNote({ id: 'x' })]),
    'delete all notes': (d) => void (d.patterns[0].notes.a = []),
    'reorder channels': (d) => void d.channels.unshift(d.channels.pop()!),
    'delete a channel and its notes': (d) => {
      d.channels.shift()
      for (const p of d.patterns) delete p.notes.a
    },
    'insert in the middle': (d) => void d.channels.splice(1, 0, { ...makeChannel('x', null), id: 'x' }, { ...makeChannel('y', null), id: 'y' }),
    'swap the plugin': (d) => void (d.channels[0].plugin = { pluginId: 'piano', params: { tone: 3 } }),
    'plugin param + data': (d) => {
      d.channels[0].plugin!.params.cut = 5
      d.channels[0].plugin!.data = { steps: [1, 2], kit: 'x' }
    },
    'optional property on and off': (d) => {
      d.playlist.clips[0].fadeIn = 10
      delete d.channels[0].rootNote
    },
    'effect in a slot': (d) => void (d.mixer[3].slots[2] = { id: 'fx', plugin: { pluginId: 'reverb', params: {} }, enabled: true, mix: 1 }),
    'mixer sends': (d) => void d.mixer[2].sends.push({ target: 5, level: 0.5 }),
    'everything reversed': (d) => {
      d.channels.reverse()
      d.playlist.clips.reverse()
      d.patterns.reverse()
    }
  }
  for (const [name, fn] of Object.entries(cases))
    it(name, () => {
      const a = base()
      const b = edit(a, fn)
      const ops = wire(diffProject(a, b))
      expect(ops.length).toBeGreaterThan(0)
      expect(validOps(ops)).toBe(true)
      expect(same(byId(applyOps(a, ops)), byId(b))).toBe(true)
      expect(same(byId(applyOps(b, wire(diffProject(b, a)))), byId(a))).toBe(true) // and back (undo)
    })

  it('sends only what changed', () => {
    const a = base()
    const b = edit(a, (d) => void (d.patterns[0].notes.a[1].vel = 0.3))
    expect(diffProject(a, b)).toEqual([{ k: 'set', p: ['patterns', 'p1', 'notes', 'a', 'n2', 'vel'], v: 0.3 }])
    expect(diffProject(a, a)).toEqual([])
  })
  it('one dragged item is one move', () => {
    const a = base()
    expect(diffProject(a, edit(a, (d) => void d.channels.push(d.channels.shift()!)))).toHaveLength(1)
  })
  it('leaves untouched parts and the input alone', () => {
    const a = base()
    const copy = structuredClone(a)
    const r = applyOps(a, [{ k: 'set', p: ['channels', 'b', 'volume'], v: 0.1 }])
    expect(a).toEqual(copy)
    expect(r.channels[0]).toBe(a.channels[0])
    expect(r.mixer).toBe(a.mixer)
    expect(r.channels[1].volume).toBe(0.1)
  })
})

describe('concurrent edits', () => {
  /** Both edits start from the same project; the server takes A's first. */
  const both = (p: Project, a: (d: Project) => void, b: (d: Project) => void): Project => {
    const oa = wire(diffProject(p, edit(p, a)))
    const ob = wire(diffProject(p, edit(p, b)))
    return applyOps(applyOps(p, oa), ob)
  }
  it('different properties of one note both stay', () => {
    const r = both(base(), (d) => void (d.patterns[0].notes.a[0].key = 40), (d) => void (d.patterns[0].notes.a[0].vel = 0.2))
    expect(r.patterns[0].notes.a[0]).toMatchObject({ key: 40, vel: 0.2 })
  })
  it('both first notes of a channel stay', () => {
    const r = both(base(), (d) => void (d.patterns[1].notes.b = [defaultNote({ id: 'x' })]), (d) => void (d.patterns[1].notes.b = [defaultNote({ id: 'y' })]))
    expect(r.patterns[1].notes.b.map((n) => n.id).sort()).toEqual(['x', 'y'])
  })
  it('deleting wins over editing, and shifts nothing else', () => {
    const r = both(base(), (d) => void d.channels.shift(), (d) => {
      d.channels[0].volume = 0.5
      d.channels[2].volume = 0.4
    })
    expect(r.channels.map((c) => c.id)).toEqual(['b', 'c'])
    expect(r.channels[1].volume).toBe(0.4)
    expect(r.channels[0].volume).toBe(0.78)
  })
  it('params of a plugin that was swapped meanwhile are dropped', () => {
    const r = both(base(), (d) => void (d.channels[0].plugin = { pluginId: 'piano', params: {} }), (d) => void (d.channels[0].plugin!.params.cut = 9))
    expect(r.channels[0].plugin).toEqual({ pluginId: 'piano', params: {} })
  })
  it('the last pattern cannot disappear', () => {
    const r = both(base(), (d) => void d.patterns.shift(), (d) => void d.patterns.pop())
    expect(r.patterns).toHaveLength(1)
  })
})

describe('sharing', () => {
  it('keeps machine-specific fields home', () => {
    const a = base()
    a.samples = [{ id: 's', name: 'S', path: '/home/me/s.wav', duration: 1, sampleRate: 44100, channels: 2, embedded: false }]
    a.mixer[1].armed = true
    a.mixer[1].inputDevice = 'mic'
    const up = stripProject(a)
    expect(up.samples[0].path).toBeNull()
    expect(up.mixer[1]).toMatchObject({ armed: false, inputDevice: null })
    expect(a.samples[0].path).toBe('/home/me/s.wav')
    expect(sharedOps([{ k: 'set', p: ['samples', 's', 'path'], v: '/x' }])).toEqual([])
    const ins = sharedOps([{ k: 'ins', p: ['samples'], a: null, v: [a.samples[0] as never] }])[0]
    expect((ins as { v: { path: unknown }[] }).v[0].path).toBeNull()
  })
  it('a saved project is what arrives', () => {
    const p = normalizeProject(base())
    expect(same(normalizeProject(JSON.parse(JSON.stringify(stripProject(p)))), stripProject(p))).toBe(true)
  })
})

describe('robustness', () => {
  it('ignores ops that do not fit', () => {
    const a = base()
    const bad = [
      { k: 'set', p: ['channels', 'zz', 'volume'], v: 1 },
      { k: 'set', p: ['mixer', 9999, 'volume'], v: 1 },
      { k: 'set', p: ['channels'], v: 'boom' },
      { k: 'set', p: ['samples'], v: [{ id: 's', path: '/etc/passwd' }] },
      { k: 'unset', p: ['mixer'] },
      { k: 'del', p: ['mixer'], ids: ['x'] },
      { k: 'mov', p: ['channels'], id: 'zz', a: null }
    ] as Op[]
    expect(same(applyOps(a, bad), a)).toBe(true)
    expect(validOps([{ k: 'set', p: ['__proto__', 'x'], v: 1 }])).toBe(false)
    expect(validOps([{ k: 'ins', p: ['channels'], a: null, v: [{}] }])).toBe(false)
  })
  it('compact keeps the last value of a drag, not across list changes', () => {
    const s = (v: number): Op => ({ k: 'set', p: ['tempo'], v })
    expect(compact([s(1), s(2), s(3)])).toEqual([s(3)])
    const del: Op = { k: 'del', p: ['channels'], ids: ['a'] }
    expect(compact([s(1), del, s(2)])).toEqual([s(1), del, s(2)])
  })
  it('reconcile returns the old object when nothing changed', () => {
    const a = base()
    expect(reconcile(a, structuredClone(a))).toBe(a)
    const b = edit(a, (d) => void (d.channels[1].pan = 1))
    const r = reconcile(a, b)
    expect(r.channels[0]).toBe(a.channels[0])
    expect(r.channels[1].plugin).toBe(a.channels[1].plugin)
    expect(r.channels[1].pan).toBe(1)
  })
  it('merges a drag into notes that changed meanwhile', () => {
    const start = [defaultNote({ id: 'n1' }), defaultNote({ id: 'n2' })]
    const mine = [{ ...start[0], key: 50 }, start[1]]
    const theirs = [start[0], { ...start[1], vel: 0.1 }, defaultNote({ id: 'n3' })]
    const path = ['patterns', 'p', 'notes', 'c']
    const root = { patterns: [{ id: 'p', notes: { c: theirs } }] }
    const r = applyOps(root, diffAt(path, start, mine)).patterns[0].notes.c
    expect(r.map((n) => [n.id, n.key, n.vel === 0.1])).toEqual([['n1', 50, false], ['n2', 60, true], ['n3', 60, false]])
  })
})
