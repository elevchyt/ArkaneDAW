// Live collaboration session: connects to the server, keeps the open project in step with everyone else's (sync.ts)
// and restores the connection when it drops. Editing goes on while disconnected; it is sent afterwards.
// Playback, windows, zoom, selection and tools stay each person's own.
import { nanoid } from 'nanoid'
import { host } from '../platform'
import { migrate } from '../store/io'
import { useProject } from '../store/project'
import { useTransport } from '../store/transport'
import { useUI } from '../store/ui'
import { usePlaylist } from '../windows/playlist/state'
import type { Project } from '../store/types'
import { receiveCursor, resetCursors, trackCursor } from './cursors'
import { setFileSession, syncFiles } from './files'
import { stripProject } from './ops'
import { PROTOCOL, type ClientMessage, type DeleteReply, type Person, type Presence, type ServerMessage } from './protocol'
import { COLOR_KEY, NAME_KEY, RECENT_KEY, remember, useCollab, type ChatLine, type RecentSession } from './store'
import { SyncDoc } from './sync'

const DEFAULT_SERVER = 'https://collab-production-f698f5d7.up.railway.app'
function serverUrl(): string {
  let own: string | null | undefined = host?.system.env('ARKANE_COLLAB_URL')
  try {
    own ||= localStorage.getItem('arkane.collab.server')
  } catch {
    /* ignore */
  }
  return (own || DEFAULT_SERVER).replace(/\/+$/, '')
}

/** Edits go out at once, then at most this often (a knob drag becomes ~40 small messages a second). */
const SEND_MS = 25
const PRESENCE_MS = 80
const PING_MS = 4000
/** No answer for this long = the connection is dead, even if the system hasn't noticed. */
const DEAD_MS = 12_000

/** This window, for as long as it is open. */
const ME = nanoid(16)

interface Live {
  base: string
  code: string
  hostKey?: string
  token: string
  name: string
  doc: SyncDoc<Project>
  loads: number
}

let live: Live | null = null
let ws: WebSocket | null = null
/** true once `welcome` arrived on the current socket */
let ready = false
let retry = 0
let retryTimer = 0
let sendTimer = 0
let lastSend = 0
let presTimer = 0
let sentPresence: Partial<Presence> = {}
let lastHeard = 0
/** We are writing someone else's changes into the store. */
let applying = false

const set = useCollab.setState
const send = (m: ClientMessage): void => {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m))
}

// ── start / join / leave ──────────────────────────────────────────────────────
/** Upload the open project and open it to others. Resolves with an error text, or null when live. */
export async function hostSession(password = ''): Promise<string | null> {
  if (useCollab.getState().status !== 'off') return null
  const { flushVstStates } = await import('../audio/vst')
  await flushVstStates().catch(() => {})
  // file marks from an earlier session mean nothing in this one
  const p = useProject.getState().project
  if (p.samples.some((s) => s.file)) useProject.setState({ project: { ...p, samples: p.samples.map(({ file: _, ...s }) => s) } })
  // what goes up is what we keep working on: edits made while it uploads are sent right after
  const project = useProject.getState().project
  return first({ t: 'host', v: PROTOCOL, person: ME, ...profile(), project: stripProject(project), password: password.trim() || undefined }, project)
}

/**
 * Open a live project in place of the current one (ask about unsaved changes first): someone's invite, or one of ours
 * again. The password is only needed the first time on this computer; `askPassword` says when.
 */
export function joinSession(code: string, password = ''): Promise<string | null> {
  if (useCollab.getState().status !== 'off') return Promise.resolve(null)
  const known = useCollab.getState().recent.find((r) => r.code === code)
  return first({ t: 'join', v: PROTOCOL, code, person: ME, ...profile(), hostKey: known?.hostKey, token: known?.token, password: password.trim() || undefined }, null)
}

const profile = (): { name: string; color: string } => {
  const { name, color } = useCollab.getState()
  return { name: name.trim() || 'Guest', color }
}

function first(hello: Extract<ClientMessage, { t: 'host' | 'join' }>, project: Project | null): Promise<string | null> {
  const base = serverUrl()
  set({ status: 'connecting', error: null, askPassword: null })
  return new Promise((resolve) => {
    let settled = false
    const done = (error: string | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) {
        ws?.close()
        ws = null
        set({ status: 'off', error })
      }
      resolve(error)
    }
    const timer = window.setTimeout(() => done('The collaboration service did not answer. Check your internet connection and try again.'), 60_000)
    let tries = 0
    const attempt = (): void => {
      if (settled) return
      connect(
        base,
        hello,
        (m) => {
          if (settled) return
          if (m.t === 'error') {
            done(m.message)
            if (m.code === 'password' && hello.t === 'join') set({ askPassword: hello.code, error: hello.password ? m.message : null })
            return
          }
          if (m.t !== 'welcome') return
          begin(base, m, project, hello.t === 'host' ? hello.password : undefined)
          done(null)
        },
        // never got through (the server may be restarting): nothing was sent yet, so trying again is safe
        (opened) => (!opened && ++tries < 5 ? window.setTimeout(attempt, 1000) : done('Could not reach the collaboration service. Check your internet connection and try again.'))
      )
    }
    attempt()
  })
}

function begin(base: string, m: Extract<ServerMessage, { t: 'welcome' }>, mine: Project | null, password?: string): void {
  if (!mine) {
    const project = migrate(m.project)
    useTransport.getState().set({ playing: false, paused: false, startTick: 0 })
    useProject.getState().load(project, null)
    useUI.getState().set({ currentPattern: project.patterns[0]?.id ?? null, selectedChannels: [], pianoRollChannel: project.channels[0]?.id ?? null })
    mine = project
  }
  useProject.getState().setShared(true)
  live = { base, code: m.code, hostKey: m.hostKey, token: m.token, name: mine.name, doc: new SyncDoc(mine, m.rev), loads: useProject.getState().loads }
  set({ code: m.code, chat: m.chat, unread: 0, chatOpen: false, unsaved: 0 })
  addRecent({ code: m.code, name: mine.name, at: Date.now(), hostKey: m.hostKey, token: m.token, locked: m.locked, password })
  welcomed(m)
  onProject(useProject.getState())
}

/** Stop taking part. The project stays open here, as it is; the one in the cloud stays too, for everyone to open again. */
export function leaveSession(): void {
  flush()
  const s = ws
  stop()
  s?.close(1000)
}

/** Host only: remove a project and its audio from the cloud. Refused while anyone has it open. */
export async function deleteLiveProject(r: RecentSession): Promise<string | null> {
  if (!r.hostKey) return 'Only the person who shared this project can delete it.'
  try {
    const res = await fetch(`${serverUrl()}/delete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: r.code, hostKey: r.hostKey }) })
    const reply = (await res.json()) as DeleteReply
    if (!reply.ok) return reply.error ?? 'The project could not be deleted.'
  } catch {
    return 'Could not reach the collaboration service. Check your internet connection and try again.'
  }
  forgetRecent(r.code)
  return null
}

function stop(): void {
  live = null
  ws = null
  ready = false
  clearTimeout(retryTimer)
  clearTimeout(sendTimer)
  clearTimeout(presTimer)
  sendTimer = presTimer = 0
  sentPresence = {}
  useProject.getState().setShared(false)
  setFileSession(null)
  resetCursors()
  set({ status: 'off', code: null, you: null, others: [], presence: {}, chat: [], unread: 0, chatOpen: false, unsaved: 0, ping: null })
}

// ── connection ────────────────────────────────────────────────────────────────
function connect(base: string, hello: ClientMessage, onMessage: (m: ServerMessage) => void, onClose: (opened: boolean) => void): void {
  const s = new WebSocket(`${base.replace(/^http/, 'ws')}/ws`)
  ws = s
  ready = false
  lastHeard = performance.now()
  let opened = false
  s.onopen = () => {
    opened = true
    s.send(JSON.stringify(hello))
  }
  s.onmessage = (e) => {
    if (ws !== s) return
    lastHeard = performance.now()
    const m = JSON.parse(e.data as string) as ServerMessage
    if (ready) receive(m)
    else onMessage(m)
  }
  s.onclose = () => {
    if (ws !== s) return
    ws = null
    if (live) lost()
    else onClose(opened)
  }
}

function lost(): void {
  ready = false
  clearTimeout(retryTimer)
  if (!live) return
  if (useCollab.getState().status !== 'reconnecting') set({ status: 'reconnecting', others: [], presence: {}, ping: null })
  resetCursors()
  const wait = retry++ ? Math.min(8000, 400 * 2 ** retry) * (0.7 + Math.random() * 0.6) : 100
  retryTimer = window.setTimeout(reconnect, wait)
}

function reconnect(): void {
  const l = live
  if (!l) return
  // keep the colour we were given, or the first to come back could take someone else's
  const color = useCollab.getState().you?.color ?? profile().color
  const hello: ClientMessage = { t: 'join', v: PROTOCOL, code: l.code, person: ME, ...profile(), color, rev: l.doc.rev, hostKey: l.hostKey, token: l.token }
  connect(
    l.base,
    hello,
    (m) => {
      if (live !== l) return
      if (m.t === 'error') {
        if (m.code === 'no-session') return gone('This project is not in the cloud any more. It is still open here: save it to keep it.')
        if (m.code === 'version' || m.code === 'password') return gone(m.message)
        return ws?.close() // busy, full: keep trying
      }
      if (m.t !== 'welcome') return
      const again = l.doc.resume(ME, m.seq, m.batches ? { batches: m.batches } : { project: migrate(m.project), rev: m.rev })
      show()
      for (const b of again) send({ t: 'op', ...b })
      set((s) => ({ chat: [...m.chat, ...s.chat.filter((c) => 'note' in c)].sort((a, b) => a.at - b.at) }))
      welcomed(m)
      flush()
    },
    lost
  )
}

function welcomed(m: Extract<ServerMessage, { t: 'welcome' }>): void {
  const l = live!
  ready = true
  retry = 0
  sentPresence = {}
  const { [ME]: _mine, ...presence } = m.presence
  set({ status: 'live', error: null, you: m.you, others: m.people.filter((p) => p.id !== ME), presence })
  for (const [id, p] of Object.entries(presence)) receiveCursor(id, p.cur)
  setFileSession({ base: l.base, code: l.code, token: m.token })
  syncFiles()
  sendPresence()
  send({ t: 'ping', at: performance.now() })
}

function gone(message: string): void {
  const s = ws
  stop()
  s?.close()
  set({ error: message, dialog: true })
}

function receive(m: ServerMessage): void {
  const l = live
  if (!l) return
  switch (m.t) {
    case 'op':
      l.doc.remote(m.rev, m.ops)
      return show()
    case 'ack':
      l.doc.ack(m.rev, m.seq)
      return show()
    case 'pres': {
      const { cur, ...rest } = m.p
      if (cur !== undefined) receiveCursor(m.id, cur)
      if (Object.keys(rest).length) set((s) => ({ presence: { ...s.presence, [m.id]: { ...NOWHERE, ...s.presence[m.id], ...rest } } }))
      return
    }
    case 'people': {
      const before = useCollab.getState().others
      const others = m.people.filter((p) => p.id !== ME)
      const you = m.people.find((p) => p.id === ME) ?? useCollab.getState().you
      const notes: ChatLine[] = [
        ...others.filter((p) => !before.some((b) => b.id === p.id)).map((p) => ({ note: `${p.name} joined`, at: Date.now(), color: p.color })),
        ...before.filter((p) => !others.some((b) => b.id === p.id)).map((p) => ({ note: `${p.name} left`, at: Date.now(), color: p.color }))
      ]
      for (const p of before) if (!others.some((b) => b.id === p.id)) receiveCursor(p.id, null)
      set((s) => ({ others, you, chat: notes.length ? [...s.chat, ...notes] : s.chat }))
      if (notes.length) useUI.getState().setHint(notes.map((n) => ('note' in n ? n.note : '')).join(', '))
      return
    }
    case 'chat':
      return set((s) => ({ chat: [...s.chat, m.m].slice(-400), unread: s.chatOpen || m.m.by === ME ? s.unread : s.unread + 1 }))
    case 'pong':
      return set({ ping: Math.round(performance.now() - m.at) })
    case 'error':
      if (m.code === 'bad') console.error('[collab]', m.message)
      return
  }
}

// ── project ───────────────────────────────────────────────────────────────────
/** Put the document's current view on screen (when it changed). */
function show(): void {
  const l = live!
  const { project } = useProject.getState()
  if (l.doc.view !== project) {
    applying = true
    useProject.setState({ project: l.doc.view, dirty: true })
    applying = false
    keepUiValid(project, l.doc.view)
    if (project.samples !== l.doc.view.samples) syncFiles()
    keepName(l.doc.view.name)
  }
  if (useCollab.getState().unsaved !== l.doc.unsaved) set({ unsaved: l.doc.unsaved })
}

/** Someone may have deleted what this window was showing. */
function keepUiValid(before: Project, now: Project): void {
  if (before.patterns === now.patterns && before.channels === now.channels) return
  const ui = useUI.getState()
  const chans = new Set(now.channels.map((c) => c.id))
  const patch: Partial<typeof ui> = {}
  if (ui.currentPattern && !now.patterns.some((p) => p.id === ui.currentPattern)) {
    const i = before.patterns.findIndex((p) => p.id === ui.currentPattern)
    patch.currentPattern = now.patterns[Math.min(Math.max(0, i), now.patterns.length - 1)]?.id ?? null
  }
  if (ui.selectedChannels.some((id) => !chans.has(id))) patch.selectedChannels = ui.selectedChannels.filter((id) => chans.has(id))
  if (ui.pianoRollChannel && !chans.has(ui.pianoRollChannel)) patch.pianoRollChannel = now.channels[0]?.id ?? null
  if (Object.keys(patch).length) ui.set(patch)
}

function onProject(s: ReturnType<typeof useProject.getState>): void {
  const l = live
  if (!l || applying) return
  // another project was opened: it has nothing to do with the session
  if (s.loads !== l.loads) return leaveSession()
  const samples = l.doc.view.samples
  if (!l.doc.local(s.project)) return
  if (samples !== s.project.samples) syncFiles()
  keepName(s.project.name)
  set({ unsaved: l.doc.unsaved })
  if (sendTimer) return
  const wait = SEND_MS - (performance.now() - lastSend)
  if (wait <= 0) flush()
  else sendTimer = window.setTimeout(flush, wait)
}

function flush(): void {
  clearTimeout(sendTimer)
  sendTimer = 0
  if (!live || !ready) return
  const b = live.doc.take()
  if (!b) return
  lastSend = performance.now()
  send({ t: 'op', ...b })
}

// ── presence ──────────────────────────────────────────────────────────────────
const NOWHERE: Omit<Presence, 'cur'> = { win: null, pattern: null, channels: [], mixer: null, sel: [] }

function sendPresence(): void {
  clearTimeout(presTimer)
  presTimer = 0
  if (!ready) return
  const ui = useUI.getState()
  const now: Omit<Presence, 'cur'> = {
    win: ui.focused,
    pattern: ui.currentPattern,
    channels: ui.pianoRollChannel && (ui.focused === 'pianoRoll' || !ui.selectedChannels.length) ? [ui.pianoRollChannel] : ui.selectedChannels.slice(0, 50),
    mixer: ui.focused === 'mixer' ? ui.selectedMixerTrack : null,
    sel: [...usePlaylist.getState().selected].slice(0, 100)
  }
  const p: Record<string, unknown> = {}
  for (const k of Object.keys(now) as (keyof typeof now)[]) if (JSON.stringify(now[k]) !== JSON.stringify(sentPresence[k])) p[k] = now[k]
  if (!Object.keys(p).length) return
  sentPresence = { ...sentPresence, ...now }
  send({ t: 'pres', p: p as Partial<Presence> })
}
const presenceSoon = (): void => {
  if (live && !presTimer) presTimer = window.setTimeout(sendPresence, PRESENCE_MS)
}
const sendCursor = (cur: Presence['cur']): void => {
  if (ready) send({ t: 'pres', p: { cur } })
}

// ── chat, profile, recent ─────────────────────────────────────────────────────
export function sendChat(text: string): boolean {
  if (!ready || !text.trim()) return false
  send({ t: 'chat', text })
  return true
}

export function setProfile(p: { name?: string; color?: string }): void {
  set(p)
  if (p.name !== undefined) remember(NAME_KEY, p.name)
  if (p.color !== undefined) remember(COLOR_KEY, p.color)
  if (ready) send({ t: 'me', ...p })
}

const KEEP = 50
function addRecent(r: RecentSession): void {
  const { recent } = useCollab.getState()
  const old = recent.find((x) => x.code === r.code)
  const rest = recent.filter((x) => x.code !== r.code)
  // our own are never dropped: this list is the only place with the key and the password
  let room = KEEP
  const next = [{ ...r, hostKey: r.hostKey ?? old?.hostKey, password: r.password ?? old?.password }, ...rest].filter((x) => room-- > 0 || x.hostKey)
  remember(RECENT_KEY, next)
  set({ recent: next })
}
/** The list of live projects shows the current name. */
function keepName(name: string): void {
  if (!live || live.name === name) return
  live.name = name
  const recent = useCollab.getState().recent.map((r) => (r.code === live!.code ? { ...r, name } : r))
  remember(RECENT_KEY, recent)
  set({ recent })
}
export function forgetRecent(code: string): void {
  const recent = useCollab.getState().recent.filter((x) => x.code !== code)
  remember(RECENT_KEY, recent)
  set({ recent })
}

/** Show me what they are looking at. */
export function goToPerson(p: Person): void {
  const at = useCollab.getState().presence[p.id]
  if (!at) return
  const ui = useUI.getState()
  const project = useProject.getState().project
  if (at.pattern && project.patterns.some((x) => x.id === at.pattern)) ui.set({ currentPattern: at.pattern })
  const channel = at.channels.find((id) => project.channels.some((c) => c.id === id))
  if (channel) ui.set({ pianoRollChannel: channel })
  if (at.mixer !== null) ui.set({ selectedMixerTrack: at.mixer })
  if (!at.win) return
  const plugin = /^plugin:(.+)$/.exec(at.win)
  const fx = /^fx:(\d+):(\d+)$/.exec(at.win)
  if (plugin || fx)
    return void import('../windows/plugin/open').then((m) => (plugin ? m.openChannelPlugin(plugin[1]) : m.openFxPlugin(Number(fx![1]), Number(fx![2]))))
  if (ui.windows[at.win]) ui.openWindow(at.win)
}

/** Started once from App. */
export function startCollab(): () => void {
  const subs = [useProject.subscribe(onProject), useUI.subscribe(presenceSoon), usePlaylist.subscribe((s, p) => s.selected !== p.selected && presenceSoon()), trackCursor(sendCursor)]
  const timer = window.setInterval(() => {
    if (!live || !ws || !ready) return
    if (performance.now() - lastHeard > DEAD_MS) {
      const dead = ws
      ws = null
      dead.close()
      return lost()
    }
    send({ t: 'ping', at: performance.now() })
  }, PING_MS)
  const online = () => {
    if (live && !ws) {
      retry = 0
      clearTimeout(retryTimer)
      reconnect()
    }
  }
  window.addEventListener('online', online)
  return () => {
    for (const u of subs) u()
    clearInterval(timer)
    window.removeEventListener('online', online)
  }
}
