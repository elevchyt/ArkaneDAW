import { beforeEach, describe, expect, it, vi } from 'vitest'

const installed = vi.hoisted(() => new Set<string>())
vi.mock('../../platform', () => ({ host: { fs: { existsSync: (p: string) => installed.has(p) } } }))
vi.mock('./native', () => ({ childProcess: null, sidecarPath: () => null }))

import { hasPluginFile, localPluginRef, useVstCatalog, type CatalogEntry } from './catalog'
import { formatPluginId } from './ids'

const entry = (path: string, uid: string): CatalogEntry =>
  ({ id: formatPluginId({ format: 'vst3', path, uid }), format: 'vst3', path, uid, name: 'x', status: 'ok' }) as unknown as CatalogEntry

describe('localPluginRef: plugins of a project made on another computer', () => {
  beforeEach(() => {
    installed.clear()
    useVstCatalog.setState({ entries: [entry('/home/b/.vst3/Synth.vst3', 'AAA'), entry('/usr/lib/vst3/Echo.vst3', 'BBB')] })
    installed.add('/home/b/.vst3/Synth.vst3').add('/usr/lib/vst3/Echo.vst3')
  })
  it('keeps a path that exists here', () => {
    const id = formatPluginId({ format: 'vst3', path: '/usr/lib/vst3/Echo.vst3', uid: 'BBB' })
    expect(localPluginRef(id)?.path).toBe('/usr/lib/vst3/Echo.vst3')
  })
  it('finds the same plugin by uid, then by file name (Windows paths too)', () => {
    expect(localPluginRef(formatPluginId({ format: 'vst3', path: '/home/a/.vst3/Renamed.vst3', uid: 'AAA' }))?.path).toBe('/home/b/.vst3/Synth.vst3')
    expect(localPluginRef(formatPluginId({ format: 'vst3', path: 'C:\\VST3\\echo.vst3', uid: '' }))?.path).toBe('/usr/lib/vst3/Echo.vst3')
  })
  it('says when it is not installed here, and never takes another format', () => {
    const other = formatPluginId({ format: 'vst3', path: '/home/a/Other.vst3', uid: 'CCC' })
    expect(localPluginRef(other)?.path).toBe('/home/a/Other.vst3')
    expect(hasPluginFile(other)).toBe(false)
    expect(hasPluginFile(formatPluginId({ format: 'clap', path: '/home/a/Synth.clap', uid: 'AAA' }))).toBe(false)
  })
})
