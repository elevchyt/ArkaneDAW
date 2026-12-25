// Project files (.arkane = JSON). Embedded audio (recordings, renders) is written as WAV next to
// the project in "<name> audio/" and referenced by path, so projects stay small and diffable.
import { host } from '../platform'
import { useProject, getProject } from './project'
import { useUI } from './ui'
import { useTransport } from './transport'
import { makeEmptyProject } from './factory'
import { normalizeProject } from './normalize'
import type { Project } from './types'
import { encodeWav, getBuffer } from '../audio/samples'
import { flushVstStates } from '../audio/vst'
import { noteSynced } from './filewatch'

export const PROJECT_EXT = 'arkane'

/** Loaded JSON → a valid project (fills defaults, drops broken references, see normalize.ts) + format upgrades. */
export function migrate(raw: unknown): Project {
  const p = normalizeProject(raw)
  // "Chiptune Drums" was folded into Chiptune (its Drums mode).
  p.channels = p.channels.map((c) =>
    c.plugin?.pluginId === 'chiptunedrums' ? { ...c, plugin: { ...c.plugin, pluginId: 'chiptune', params: { ...c.plugin.params, mode: 1 } } } : c
  )
  return p
}

export async function saveProjectTo(path: string): Promise<void> {
  if (!host) throw new Error('Saving requires the desktop app')
  // Pull the latest state chunks from running VST/CLAP instances into the project first.
  await flushVstStates()
  const project = getProject()
  const dir = host.path.dirname(path)
  const base = host.path.basename(path).replace(/\.[^.]+$/, '')
  const audioDir = host.path.join(dir, `${base} audio`)
  const samples = []
  for (const s of project.samples) {
    if (s.embedded || !s.path) {
      const buf = getBuffer(s.id)
      if (!buf) {
        samples.push(s)
        continue
      }
      await host.fsp.mkdir(audioDir, { recursive: true })
      const file = host.path.join(audioDir, `${s.name.replace(/[^\w\- ]+/g, '_')}-${s.id}.wav`)
      await host.fsp.writeFile(file, Buffer.from(encodeWav(buf, 24)))
      samples.push({ ...s, path: file, embedded: false })
    } else samples.push(s)
  }
  const out: Project = { ...project, samples, name: project.name === 'Untitled' ? base : project.name }
  // indented so the file can be diffed and edited by hand / by other tools (see docs/PROJECT_FORMAT.md)
  const text = `${JSON.stringify(out, null, 1)}\n`
  await host.fsp.writeFile(path, text)
  noteSynced(path, text)
  // others may have edited in the meantime (live session): only the saved samples' paths change
  const saved = new Map(samples.map((s) => [s.id, s]))
  const now = getProject()
  useProject.setState({
    project: { ...now, name: now.name === 'Untitled' ? out.name : now.name, samples: now.samples.map((s) => ({ ...s, path: saved.get(s.id)?.path ?? s.path, embedded: saved.get(s.id)?.embedded ?? s.embedded })) }
  })
  useProject.getState().markSaved(path)
  addRecent(path)
}

/**
 * FILE › Save a local copy (live session): the project as it is now plus all its audio, in a folder of its own, so
 * it opens without the cloud. The session and the open project are left as they are. Returns the path, or null.
 */
export async function saveLocalCopy(): Promise<string | null> {
  if (!host) return null
  const r = await host.dialog.save({ title: 'Save a local copy', defaultPath: `${getProject().name}.${PROJECT_EXT}`, filters: [{ name: 'ArkaneDAW project', extensions: [PROJECT_EXT] }] })
  if (r.canceled || !r.filePath) return null
  const path = r.filePath.endsWith(`.${PROJECT_EXT}`) ? r.filePath : `${r.filePath}.${PROJECT_EXT}`
  await writeCopy(path)
  addRecent(path)
  return path
}

/** Writes `path` and `<name> audio/` with a copy of every sample. */
export async function writeCopy(path: string): Promise<void> {
  await flushVstStates()
  const project = getProject()
  const base = host!.path.basename(path).replace(/\.[^.]+$/, '')
  const audioDir = host!.path.join(host!.path.dirname(path), `${base} audio`)
  const samples = []
  for (const { file: _cloud, ...s } of project.samples) {
    const buf = getBuffer(s.id)
    const onDisk = !!s.path && host!.fs.existsSync(s.path)
    if (!onDisk && !buf) {
      samples.push(s) // still on someone else's computer
      continue
    }
    await host!.fsp.mkdir(audioDir, { recursive: true })
    const ext = onDisk ? host!.path.extname(s.path!) : '.wav'
    const to = host!.path.join(audioDir, `${s.name.replace(/[^\w\- ]+/g, '_')}-${s.id}${ext}`)
    if (!onDisk) await host!.fsp.writeFile(to, Buffer.from(encodeWav(buf!, 24)))
    else if (s.path !== to) await host!.fsp.copyFile(s.path!, to)
    samples.push({ ...s, path: to, embedded: false })
  }
  const text = `${JSON.stringify({ ...project, samples }, null, 1)}\n`
  await host!.fsp.writeFile(path, text)
  if (path === useProject.getState().filePath) {
    noteSynced(path, text)
    useProject.getState().markSaved(path)
  }
}

export async function saveProject(saveAs = false): Promise<void> {
  if (!host) return
  let path = useProject.getState().filePath
  if (!path || saveAs) {
    const r = await host.dialog.save({ title: 'Save project', defaultPath: `${getProject().name}.${PROJECT_EXT}`, filters: [{ name: 'ArkaneDAW project', extensions: [PROJECT_EXT] }] })
    if (r.canceled || !r.filePath) return
    path = r.filePath.endsWith(`.${PROJECT_EXT}`) ? r.filePath : `${r.filePath}.${PROJECT_EXT}`
  }
  await saveProjectTo(path)
}

/** Ctrl+N: save as "<name>_2", "<name>_3"... */
export async function saveNewVersion(): Promise<void> {
  if (!host) return
  const cur = useProject.getState().filePath
  if (!cur) return saveProject(true)
  const m = cur.match(/^(.*?)(?:_(\d+))?\.arkane$/)
  let n = m?.[2] ? Number(m[2]) + 1 : 2
  let next = `${m?.[1]}_${n}.${PROJECT_EXT}`
  while (host.fs.existsSync(next)) next = `${m?.[1]}_${++n}.${PROJECT_EXT}`
  await saveProjectTo(next)
}

export async function openProjectFrom(path: string): Promise<void> {
  if (!host) return
  const text = await host.fsp.readFile(path, 'utf8')
  const project = migrate(JSON.parse(text))
  noteSynced(path, text)
  useTransport.getState().set({ playing: false, paused: false, startTick: 0 })
  useProject.getState().load(project, path)
  useUI.getState().set({ currentPattern: project.patterns[0]?.id ?? null, selectedChannels: [], pianoRollChannel: project.channels[0]?.id ?? null })
  addRecent(path)
}

export async function openProject(): Promise<void> {
  if (!host) return
  const r = await host.dialog.open({ title: 'Open project', filters: [{ name: 'ArkaneDAW project', extensions: [PROJECT_EXT] }], properties: ['openFile'] })
  if (r.canceled || !r.filePaths[0]) return
  await openProjectFrom(r.filePaths[0])
}

export function newProject(template?: () => Project): void {
  const p = template ? template() : makeEmptyProject()
  useProject.getState().load(p, null)
  useUI.getState().set({ currentPattern: p.patterns[0].id, selectedChannels: [], pianoRollChannel: p.channels[0]?.id ?? null })
  showOnlyChannelRack()
}

/** A fresh project starts with just the Channel rack (pattern editor) on screen. */
export function showOnlyChannelRack(): void {
  const ui = useUI.getState()
  for (const [id, w] of Object.entries(ui.windows)) if (w.open && id !== 'channelRack') ui.closeWindow(id)
  ui.openWindow('channelRack', { kind: 'channelRack', title: 'Channel rack' })
}

const RECENT_KEY = 'arkane.recent'
export function recentFiles(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]
  } catch {
    return []
  }
}
function addRecent(path: string): void {
  const list = [path, ...recentFiles().filter((p) => p !== path)].slice(0, 10)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list))
  } catch {
    /* ignore */
  }
}
