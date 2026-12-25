// Audio files of a live session. Whoever has a sample's file uploads it (once: files are named by their content);
// everyone else downloads it in the background into a cache on disk, and it starts sounding as soon as it is there.
import { host } from '../platform'
import { encodeWav, decode, getBuffer, loadSample, putBuffer } from '../audio/samples'
import { getEngine } from '../audio/transport'
import { editProject, getProject, useProject } from '../store/project'
import type { Sample } from '../store/types'
import { AUDIO_EXTS, LIMITS, type FileReply, type FileRequest } from './protocol'
import { useCollab, type FileState } from './store'

export interface FileSession {
  /** http(s) address of the server */
  base: string
  code: string
  token: string
}

const PARALLEL = 3
let session: FileSession | null = null
const busy = new Set<string>()
const queue: { id: string; run: () => Promise<void> }[] = []
let running = 0
/** Paths known to exist, so a scan doesn't hit the disk for every sample. */
const seen = new Set<string>()

const setState = (id: string, f: FileState): void => useCollab.setState((s) => ({ files: { ...s.files, [id]: f } }))
const sampleOf = (id: string): Sample | undefined => getProject().samples.find((s) => s.id === id)

function isHere(s: Sample): boolean {
  if (getBuffer(s.id)) return true
  if (!host || !s.path) return false
  if (seen.has(s.path)) return true
  if (!host.fs.existsSync(s.path)) return false
  seen.add(s.path)
  return true
}

export function setFileSession(s: FileSession | null): void {
  session = s
  queue.length = 0
  busy.clear()
  if (!s) useCollab.setState({ files: {} })
}

/** Look for samples to upload or download. Cheap; called whenever the sample list changes. */
export function syncFiles(): void {
  if (!session) return
  const files = useCollab.getState().files
  for (const s of getProject().samples) {
    if (busy.has(s.id)) continue
    const here = isHere(s)
    if (s.file && here) {
      if (files[s.id]?.s !== 'ready') setState(s.id, { s: 'ready' })
    } else if (files[s.id]?.s === 'error') continue
    else if (s.file) start(s.id, 'down')
    else if (here) start(s.id, 'up')
    else if (files[s.id]?.s !== 'waiting') setState(s.id, { s: 'waiting' })
  }
}

export function retryFile(id: string): void {
  if (useCollab.getState().files[id]?.s !== 'error') return
  setState(id, { s: 'waiting' })
  syncFiles()
}

function start(id: string, dir: 'up' | 'down'): void {
  const mine = session
  busy.add(id)
  setState(id, { s: dir, progress: 0 })
  queue.push({
    id,
    run: async () => {
      for (let attempt = 0; ; attempt++) {
        if (session !== mine) return
        try {
          if (dir === 'up') await upload(id, mine!)
          else await download(id, mine!)
          break
        } catch (e) {
          if (session !== mine) return
          const final = e instanceof Refused
          if (final || attempt >= 3) {
            setState(id, { s: 'error', message: (e as Error).message })
            break
          }
          await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt))
        }
      }
      if (session === mine) busy.delete(id)
    }
  })
  pump()
}

function pump(): void {
  while (running < PARALLEL && queue.length) {
    running++
    void queue
      .shift()!
      .run()
      .finally(() => {
        running--
        pump()
      })
  }
}

/** The server said no: trying again won't help. */
class Refused extends Error {}

async function ask(s: FileSession, r: Pick<FileRequest, 'op' | 'hash' | 'ext' | 'size'>): Promise<FileReply> {
  const res = await fetch(`${s.base}/files`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: s.code, token: s.token, ...r }) })
  const reply = (await res.json()) as FileReply
  if (reply.error && res.status === 400) throw new Refused(reply.error)
  if (!res.ok) throw new Error(reply.error ?? `HTTP ${res.status}`)
  return reply
}

const sha256 = async (data: Uint8Array): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>)), (b) => b.toString(16).padStart(2, '0')).join('')

const extOf = (path: string): string => /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? ''

async function upload(id: string, s: FileSession): Promise<void> {
  const sample = sampleOf(id)
  if (!sample) return
  let ext = sample.path ? extOf(sample.path) : 'wav'
  let data: Uint8Array
  if (host && sample.path && AUDIO_EXTS.includes(ext) && host.fs.existsSync(sample.path)) data = new Uint8Array(await host.fsp.readFile(sample.path))
  else {
    // a recording or render that only lives in memory
    const buf = getBuffer(id)
    if (!buf) throw new Refused('The audio file was not found on this computer.')
    data = new Uint8Array(encodeWav(buf, 24))
    ext = 'wav'
  }
  if (data.byteLength > LIMITS.file) throw new Refused(`Larger than ${LIMITS.file / 1024 ** 2} MB, so it can't be shared.`)
  const hash = await sha256(data)
  const file = { hash, ext, size: data.byteLength }
  const r = await ask(s, { op: 'put', ...file })
  if (r.url) {
    const progress = (n: number) => session === s && setState(id, { s: 'up', progress: n / data.byteLength })
    if (host?.net) await host.net.put(r.url, data, progress)
    else {
      const res = await fetch(r.url, { method: 'PUT', body: data as Uint8Array<ArrayBuffer> })
      if (!res.ok) throw new Error(`Upload failed (${res.status})`)
    }
    await ask(s, { op: 'done', ...file })
  }
  if (session !== s) return
  editProject('Share audio', (d) => {
    const x = d.samples.find((y) => y.id === id)
    if (x) x.file = file
  }, { undoable: false })
  setState(id, { s: 'ready' })
}

let cacheDir: Promise<string> | null = null
/** Downloaded audio, by content: the same file is never fetched twice, whatever the session. */
function cache(): Promise<string> {
  cacheDir ??= host!.paths().then(async (p) => {
    const dir = host!.path.join(p.userData, 'collab-audio')
    await host!.fsp.mkdir(dir, { recursive: true })
    return dir
  })
  return cacheDir
}

async function download(id: string, s: FileSession): Promise<void> {
  const file = sampleOf(id)?.file
  if (!file) return
  // the name comes from someone else's computer and becomes a path on this one
  if (!/^[0-9a-f]{64}$/.test(file.hash) || !AUDIO_EXTS.includes(file.ext)) throw new Refused('Not an audio file.')
  const path = host ? host.path.join(await cache(), `${file.hash}.${file.ext}`) : null
  let data: Uint8Array | null = null
  if (!path || !host!.fs.existsSync(path)) {
    const { url } = await ask(s, { op: 'get', hash: file.hash, ext: file.ext })
    if (!url) throw new Error('No download address')
    const progress = (n: number) => session === s && setState(id, { s: 'down', progress: n / Math.max(1, file.size) })
    if (host?.net) data = await host.net.get(url, LIMITS.file, progress)
    else {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`Download failed (${res.status})`)
      data = new Uint8Array(await res.arrayBuffer())
    }
    if ((await sha256(data)) !== file.hash) throw new Error('The file arrived damaged.')
    if (path) {
      await host!.fsp.writeFile(`${path}.${id}.part`, data)
      await host!.fsp.rename(`${path}.${id}.part`, path)
    }
  }
  if (session !== s || !sampleOf(id)) return
  if (path) {
    // embedded: saving a local copy puts it in the project's own audio folder
    editProject('Audio downloaded', (d) => {
      const x = d.samples.find((y) => y.id === id)
      if (x) Object.assign(x, { path, embedded: true })
    }, { undoable: false })
    await loadSample(sampleOf(id)!)
  } else {
    putBuffer(id, await decode(data!.slice().buffer as ArrayBuffer))
    useProject.setState((st) => ({ project: { ...st.project } })) // repaint
  }
  refreshPlugins(id)
  setState(id, { s: 'ready' })
}

/** Instruments and effects that play this sample were waiting for it. */
function refreshPlugins(sampleId: string): void {
  const e = getEngine()
  if (!e) return
  const uses = (data: unknown): boolean => !!data && typeof data === 'object' && JSON.stringify(data).includes(JSON.stringify(sampleId))
  const p = getProject()
  for (const c of p.channels) if (c.plugin && uses(c.plugin.data)) e.channelPlugin(c.id)?.setData(c.plugin.data)
  p.mixer.forEach((t, i) => t.slots.forEach((x, j) => x && uses(x.plugin.data) && e.fxPlugin(i, j)?.setData(x.plugin.data)))
}

/** Total size and number of the audio files a new session would upload. */
export async function uploadSize(): Promise<{ count: number; bytes: number; missing: number }> {
  let bytes = 0
  let count = 0
  let missing = 0
  for (const s of getProject().samples) {
    const buf = getBuffer(s.id)
    if (host && s.path && host.fs.existsSync(s.path)) bytes += (await host.fsp.stat(s.path)).size
    else if (buf) bytes += buf.length * buf.numberOfChannels * 3
    else {
      missing++
      continue
    }
    count++
  }
  return { count, bytes, missing }
}
