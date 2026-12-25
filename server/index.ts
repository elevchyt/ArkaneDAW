// ArkaneDAW collaboration server (Bun, no dependencies).
//
//   WebSocket /ws   one room per session: takes everyone's ops, puts them in one order, saves them, passes them on
//   POST /files     where to upload / download a session's audio files (presigned bucket URLs, so the audio itself
//                   never goes through this process)
//   POST /delete    the host removes a project from the cloud
//   GET  /health
//
// Every batch of ops is in SQLite before it is acknowledged: what a client shows as "saved" survives a restart.
// One process owns all rooms, so run exactly one replica.
import { Database } from 'bun:sqlite'
import type { ServerWebSocket } from 'bun'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { applyOps, sharedOps, stripProject, validOps } from '../src/renderer/src/collab/ops'
import {
  AUDIO_EXTS,
  CODE_ALPHABET,
  CODE_LENGTH,
  LIMITS,
  PERSON_COLORS,
  PROTOCOL,
  type Batch,
  type ChatMessage,
  type ClientMessage,
  type DeleteReply,
  type DeleteRequest,
  type FileReply,
  type FileRequest,
  type Person,
  type Presence,
  type ServerMessage
} from '../src/renderer/src/collab/protocol'

const env = process.env
const DATA = env.DATA_DIR ?? env.RAILWAY_VOLUME_MOUNT_PATH ?? './data'
const PORT = Number(env.PORT ?? 8790)
/** Sessions nobody opened for this long are deleted, files included. */
const TTL_DAYS = Number(env.SESSION_TTL_DAYS ?? 30)
/** All sessions' audio together: a ceiling on the storage bill. */
const MAX_TOTAL_BYTES = Number(env.MAX_TOTAL_GB ?? 50) * 1024 ** 3
const DAY = 86_400_000

mkdirSync(DATA, { recursive: true })
const db = new Database(join(DATA, 'collab.sqlite'), { create: true })
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS sessions (
    code TEXT PRIMARY KEY, token TEXT NOT NULL, host_key TEXT NOT NULL,
    created INTEGER NOT NULL, used INTEGER NOT NULL,
    rev INTEGER NOT NULL, project TEXT NOT NULL, seqs TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ops (
    code TEXT NOT NULL, rev INTEGER NOT NULL, by TEXT NOT NULL, seq INTEGER NOT NULL, ops TEXT NOT NULL,
    PRIMARY KEY (code, rev)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL, msg TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS chat_code ON chat (code, id);
  CREATE TABLE IF NOT EXISTS files (
    code TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (code, name)
  ) WITHOUT ROWID;
`)
// argon2 hash, null = no password. The password itself only stays on the host's computer.
if (!db.query<{ name: string }, []>('PRAGMA table_info(sessions)').all().some((c) => c.name === 'password')) db.exec('ALTER TABLE sessions ADD COLUMN password TEXT')
const q = {
  create: db.query('INSERT INTO sessions (code, token, host_key, created, used, rev, project, seqs, password) VALUES (?1, ?2, ?3, ?4, ?4, 0, ?5, ?6, ?7)'),
  session: db.query<{ code: string; token: string; host_key: string; used: number; rev: number; project: string; seqs: string; password: string | null }, [string]>('SELECT * FROM sessions WHERE code = ?1'),
  access: db.query<{ token: string; host_key: string; password: string | null }, [string]>('SELECT token, host_key, password FROM sessions WHERE code = ?1'),
  token: db.query<{ token: string }, [string]>('SELECT token FROM sessions WHERE code = ?1'),
  used: db.query('UPDATE sessions SET used = ?2 WHERE code = ?1'),
  snapshot: db.query('UPDATE sessions SET rev = ?2, project = ?3, seqs = ?4, used = ?5 WHERE code = ?1'),
  addOps: db.query('INSERT INTO ops (code, rev, by, seq, ops) VALUES (?1, ?2, ?3, ?4, ?5)'),
  ops: db.query<{ rev: number; by: string; seq: number; ops: string }, [string]>('SELECT rev, by, seq, ops FROM ops WHERE code = ?1 ORDER BY rev'),
  trimOps: db.query('DELETE FROM ops WHERE code = ?1 AND rev <= ?2'),
  addChat: db.query('INSERT INTO chat (code, msg) VALUES (?1, ?2)'),
  chat: db.query<{ id: number; msg: string }, [string, number]>('SELECT id, msg FROM chat WHERE code = ?1 ORDER BY id DESC LIMIT ?2'),
  file: db.query<{ size: number }, [string, string]>('SELECT size FROM files WHERE code = ?1 AND name = ?2'),
  addFile: db.query('INSERT OR REPLACE INTO files (code, name, size) VALUES (?1, ?2, ?3)'),
  files: db.query<{ name: string }, [string]>('SELECT name FROM files WHERE code = ?1'),
  filesSize: db.query<{ n: number | null }, [string]>('SELECT SUM(size) n FROM files WHERE code = ?1'),
  allSize: db.query<{ n: number | null }, []>('SELECT SUM(size) n FROM files'),
  expired: db.query<{ code: string }, [number]>('SELECT code FROM sessions WHERE used < ?1')
}

// ── audio files ───────────────────────────────────────────────────────────────
interface Store {
  putUrl(key: string, origin: string): string
  getUrl(key: string, origin: string): string
  size(key: string): Promise<number | null>
  remove(key: string): Promise<void>
}
const virtual = env.S3_URL_STYLE === 'virtual'
const s3 = env.S3_BUCKET
  ? new Bun.S3Client({
      bucket: env.S3_BUCKET,
      // virtual-hosted style: the bucket is part of the host name, which Bun expects in the endpoint
      endpoint: virtual ? env.S3_ENDPOINT?.replace('://', `://${env.S3_BUCKET}.`) : env.S3_ENDPOINT,
      region: env.S3_REGION ?? 'auto',
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      virtualHostedStyle: virtual
    } as Bun.S3Options)
  : null
const blobPath = (key: string) => join(DATA, 'blobs', key)
const store: Store = s3
  ? {
      putUrl: (k) => s3.presign(k, { method: 'PUT', expiresIn: 3600 }),
      getUrl: (k) => s3.presign(k, { method: 'GET', expiresIn: 3600 }),
      size: async (k) => {
        try {
          return (await s3.stat(k)).size
        } catch {
          return null
        }
      },
      remove: (k) => s3.delete(k)
    }
  : {
      // development without a bucket: files on disk, served by this process
      putUrl: (k, origin) => `${origin}/blob/${k}`,
      getUrl: (k, origin) => `${origin}/blob/${k}`,
      size: async (k) => ((await Bun.file(blobPath(k)).exists()) ? Bun.file(blobPath(k)).size : null),
      remove: (k) => Bun.file(blobPath(k)).delete()
    }
const BLOB = new RegExp(`^/blob/([${CODE_ALPHABET}]{${CODE_LENGTH}}/[0-9a-f]{64}\\.[a-z0-9]{2,5})$`)

async function files(r: FileRequest, origin: string): Promise<FileReply> {
  if (typeof r?.code !== 'string' || typeof r.token !== 'string') return { error: 'bad request' }
  const s = q.token.get(r.code)
  if (!s || !safeEqual(s.token, r.token)) return { error: 'This session does not exist any more.' }
  if (!/^[0-9a-f]{64}$/.test(r.hash) || !AUDIO_EXTS.includes(r.ext)) return { error: 'Not an audio file.' }
  const name = `${r.hash}.${r.ext}`
  const key = `${r.code}/${name}`
  const known = q.file.get(r.code, name)
  if (r.op === 'get') return known ? { url: store.getUrl(key, origin) } : { error: 'not uploaded yet' }
  if (known) return { have: true }
  const fits = (size: number): string | null =>
    !(size >= 0) || size > LIMITS.file
      ? `Files can be up to ${LIMITS.file / 1024 ** 2} MB.`
      : (q.filesSize.get(r.code)?.n ?? 0) + size > LIMITS.sessionFiles
        ? `A session can hold up to ${LIMITS.sessionFiles / 1024 ** 3} GB of audio.`
        : (q.allSize.get()?.n ?? 0) + size > MAX_TOTAL_BYTES
          ? 'The collaboration service is out of storage right now.'
          : null
  if (r.op === 'put') {
    const error = fits(Number(r.size))
    return error ? { error } : { url: store.putUrl(key, origin) }
  }
  // done: trust the bucket's size, not the client's
  const size = await store.size(key)
  if (size === null) return { error: 'The upload did not arrive.' }
  const error = fits(size)
  if (error) {
    await store.remove(key).catch(() => {})
    return { error }
  }
  q.addFile.run(r.code, name, size)
  return { have: true }
}

// ── rooms ─────────────────────────────────────────────────────────────────────
interface Conn {
  ip: string
  room: Room | null
  person: Person | null
  /** being let in: a password takes a moment to check */
  entering: boolean
  /** message budget, refilled over time */
  budget: number
  at: number
}
type Socket = ServerWebSocket<Conn>

const send = (ws: Socket, m: ServerMessage) => void ws.send(JSON.stringify(m))
const TAIL = 3000
const SNAPSHOT_EVERY = 300
const SNAPSHOT_MS = 30_000

class Room {
  sockets = new Map<string, Socket>()
  presence: Record<string, Presence> = {}
  tail: Batch[] = []
  saved: number
  savedAt = Date.now()
  closing: ReturnType<typeof setTimeout> | null = null

  constructor(
    readonly code: string,
    readonly token: string,
    readonly hostKey: string,
    readonly locked: boolean,
    public rev: number,
    public project: object,
    public seqs: Record<string, number>
  ) {
    this.saved = rev
  }

  people(): Person[] {
    return [...this.sockets.values()].map((s) => s.data.person!)
  }

  cast(m: ServerMessage, except?: string): void {
    const text = JSON.stringify(m)
    for (const [id, ws] of this.sockets) if (id !== except) ws.send(text)
  }

  op(ws: Socket, seq: number, ops: unknown): void {
    const by = ws.data.person!.id
    if (!Number.isInteger(seq) || !validOps(ops)) return send(ws, { t: 'error', code: 'bad', message: 'This change could not be read by the server.' })
    // sent again after a reconnect, but it had arrived
    if (seq <= (this.seqs[by] ?? 0)) return send(ws, { t: 'ack', rev: this.rev, seq })
    const shared = sharedOps(ops)
    this.project = applyOps(this.project, shared)
    this.seqs[by] = seq
    const batch: Batch = { rev: ++this.rev, by, seq, ops: shared }
    q.addOps.run(this.code, batch.rev, by, seq, JSON.stringify(shared))
    this.tail.push(batch)
    if (this.tail.length > TAIL * 1.2) this.tail.splice(0, this.tail.length - TAIL)
    this.cast({ t: 'op', ...batch }, by)
    send(ws, { t: 'ack', rev: batch.rev, seq })
    if (this.rev - this.saved >= SNAPSHOT_EVERY && Date.now() - this.savedAt > SNAPSHOT_MS) this.snapshot()
  }

  /** Fold the op log into the stored project. */
  snapshot(): void {
    if (this.rev !== this.saved) {
      db.transaction(() => {
        q.snapshot.run(this.code, this.rev, JSON.stringify(this.project), JSON.stringify(this.seqs), Date.now())
        q.trimOps.run(this.code, this.rev)
      })()
    } else q.used.run(this.code, Date.now())
    this.saved = this.rev
    this.savedAt = Date.now()
  }

  /** What `rev` is missing, or null when that is further back than we remember. */
  since(rev: number | undefined): Batch[] | null {
    if (rev === undefined || rev > this.rev) return null
    if (rev === this.rev) return []
    return this.tail.length && this.tail[0].rev <= rev + 1 ? this.tail.slice(rev + 1 - this.tail[0].rev) : null
  }

  color(want: unknown, id: string): string {
    const taken = new Set(this.people().filter((p) => p.id !== id).map((p) => p.color))
    if (typeof want === 'string' && PERSON_COLORS.includes(want) && !taken.has(want)) return want
    return PERSON_COLORS.find((c) => !taken.has(c)) ?? PERSON_COLORS[0]
  }

  enter(ws: Socket, m: { person: string; name: string; color?: string; rev?: number }, host: boolean, creating: boolean): void {
    if (this.closing) clearTimeout(this.closing)
    this.closing = null
    const old = this.sockets.get(m.person)
    if (old && old !== ws) {
      old.data.room = null
      old.close(4001, 'replaced')
    }
    this.sockets.delete(m.person)
    const you: Person = { id: m.person, name: cleanName(m.name), color: this.color(m.color, m.person), host }
    ws.data.room = this
    ws.data.person = you
    this.sockets.set(you.id, ws)
    this.presence[you.id] ??= { cur: null, win: null, pattern: null, channels: [], mixer: null, sel: [] }
    q.used.run(this.code, Date.now())
    const batches = creating ? [] : this.since(m.rev)
    send(ws, {
      t: 'welcome',
      code: this.code,
      you,
      people: this.people(),
      presence: this.presence,
      chat: q.chat
        .all(this.code, LIMITS.chatHistory)
        .reverse()
        .map((r) => ({ ...(JSON.parse(r.msg) as ChatMessage), id: r.id })),
      rev: this.rev,
      seq: this.seqs[you.id] ?? 0,
      token: this.token,
      hostKey: host ? this.hostKey : undefined,
      locked: this.locked,
      ...(batches ? { batches } : { project: this.project })
    })
    this.cast({ t: 'people', people: this.people() }, you.id)
  }

  leave(ws: Socket): void {
    const id = ws.data.person?.id
    if (!id || this.sockets.get(id) !== ws) return
    this.sockets.delete(id)
    delete this.presence[id]
    this.cast({ t: 'people', people: this.people() })
    if (this.sockets.size) return
    this.snapshot()
    // keep it warm for a moment: most of these are reconnects
    this.closing = setTimeout(() => rooms.delete(this.code), 60_000)
  }
}

const rooms = new Map<string, Room>()

function openRoom(code: string): Room | null {
  const live = rooms.get(code)
  if (live) return live
  const s = q.session.get(code)
  if (!s) return null
  const log = q.ops.all(code).map((o) => ({ ...o, ops: JSON.parse(o.ops) }) as Batch)
  const seqs = JSON.parse(s.seqs) as Record<string, number>
  let project = JSON.parse(s.project) as object
  let rev = s.rev
  for (const b of log) {
    if (b.rev <= s.rev) continue
    project = applyOps(project, b.ops)
    seqs[b.by] = b.seq
    rev = b.rev
  }
  const room = new Room(code, s.token, s.host_key, !!s.password, rev, project, seqs)
  room.saved = s.rev
  room.tail = log
  rooms.set(code, room)
  return room
}

/** Only when nobody has it open: a project never disappears under someone's hands. */
async function hostDelete(r: DeleteRequest | null, ip: string): Promise<DeleteReply> {
  if (typeof r?.code !== 'string' || typeof r.hostKey !== 'string') return { error: 'bad request' }
  if (limited(`join:${ip}`, 15, 60_000, false)) return { error: 'Too many tries. Try again in a minute.' }
  const s = q.access.get(r.code)
  if (!s) return { ok: true }
  if (!safeEqual(s.host_key, r.hostKey)) {
    limited(`join:${ip}`, 15, 60_000)
    return { error: 'Only the person who shared this project can delete it.' }
  }
  const here = rooms.get(r.code)?.sockets.size ?? 0
  if (here) return { error: `${here === 1 ? 'Someone has' : `${here} people have`} this project open right now. Delete it when nobody is working on it.` }
  const room = rooms.get(r.code)
  if (room?.closing) clearTimeout(room.closing)
  await deleteSession(r.code)
  return { ok: true }
}

async function deleteSession(code: string): Promise<void> {
  const names = q.files.all(code).map((f) => f.name)
  rooms.delete(code)
  db.transaction(() => {
    for (const t of ['ops', 'chat', 'files', 'sessions']) db.query(`DELETE FROM ${t} WHERE code = ?1`).run(code)
  })()
  for (const n of names) await store.remove(`${code}/${n}`).catch((e) => console.error('[files] delete failed', n, String(e)))
}

// ── helpers ───────────────────────────────────────────────────────────────────
const cleanName = (v: unknown): string =>
  (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, LIMITS.name) : '') || 'Guest'
/** Only well-formed values are passed on: they end up in the other people's UI code. */
function cleanPresence(v: unknown): Partial<Presence> {
  const p = (typeof v === 'object' && v ? v : {}) as Record<string, unknown>
  const str = (x: unknown): string | null => (typeof x === 'string' ? x.slice(0, 100) : null)
  const ids = (x: unknown): string[] => (Array.isArray(x) ? x.filter((i): i is string => typeof i === 'string' && i.length <= 100).slice(0, 100) : [])
  const out: Partial<Presence> = {}
  if ('cur' in p) {
    const c = p.cur as Record<string, unknown> | null
    const ok = c && typeof c.s === 'string' && Number.isFinite(c.x) && Number.isFinite(c.y)
    out.cur = ok ? { s: str(c.s)!, x: c.x as number, y: c.y as number, ...(typeof c.c === 'string' ? { c: str(c.c)! } : {}) } : null
  }
  if ('win' in p) out.win = str(p.win)
  if ('pattern' in p) out.pattern = str(p.pattern)
  if ('mixer' in p) out.mixer = Number.isInteger(p.mixer) ? (p.mixer as number) : null
  if ('channels' in p) out.channels = ids(p.channels)
  if ('sel' in p) out.sel = ids(p.sel)
  return out
}
const secret = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64url')
function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}
function newCode(): string {
  for (;;) {
    let c = ''
    while (c.length < CODE_LENGTH) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 240 && c.length < CODE_LENGTH) c += CODE_ALPHABET[b % CODE_ALPHABET.length]
    if (!q.token.get(c)) return c
  }
}

/** Per-address limits: guessing codes and creating piles of sessions are the two things worth slowing down. */
const hits = new Map<string, { n: number; until: number }>()
function limited(key: string, max: number, ms: number, count = true): boolean {
  const now = Date.now()
  let h = hits.get(key)
  if (!h || h.until < now) hits.set(key, (h = { n: 0, until: now + ms }))
  if (h.n >= max) return true
  if (count) h.n++
  return false
}

const validPerson = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{8,40}$/.test(v)
const looksLikeProject = (v: unknown): v is object => {
  const p = v as Record<string, unknown> | null
  return (
    typeof p === 'object' && !!p && ['channels', 'patterns', 'mixer', 'samples', 'markers', 'automations'].every((k) => Array.isArray(p[k])) &&
    Array.isArray((p.playlist as Record<string, unknown>)?.clips) && Array.isArray((p.playlist as Record<string, unknown>)?.tracks) && !!(p.patterns as unknown[]).length
  )
}

/** Someone creates a session or asks to be let in. */
async function enter(ws: Socket, m: Extract<ClientMessage, { t: 'host' | 'join' }>): Promise<void> {
  const { ip } = ws.data
  const gone = (): boolean => ws.readyState !== WebSocket.OPEN
  if (m.v !== PROTOCOL) return send(ws, { t: 'error', code: 'version', message: 'Update ArkaneDAW to use Live Collaboration.' })
  if (m.password !== undefined && (typeof m.password !== 'string' || m.password.length > LIMITS.password))
    return send(ws, { t: 'error', code: 'bad', message: `Passwords can have up to ${LIMITS.password} characters.` })
  if (m.t === 'host') {
    if (!looksLikeProject(m.project)) return send(ws, { t: 'error', code: 'bad', message: 'This project could not be read by the server.' })
    if (limited(`host:${ip}`, 20, 3_600_000)) return send(ws, { t: 'error', code: 'busy', message: 'Too many new sessions from here. Try again in an hour.' })
    const password = m.password ? await Bun.password.hash(m.password, { algorithm: 'argon2id', memoryCost: 19456, timeCost: 2 }) : null
    if (gone()) return
    const project = stripProject(m.project)
    const code = newCode()
    const room = new Room(code, secret(), secret(), !!password, 0, project, {})
    q.create.run(code, room.token, room.hostKey, Date.now(), JSON.stringify(project), '{}', password)
    rooms.set(code, room)
    return room.enter(ws, m, true, true)
  }
  const busy = () => send(ws, { t: 'error', code: 'busy', message: 'Too many wrong tries. Try again in a minute.' })
  const missing = () => send(ws, { t: 'error', code: 'no-session', message: 'No project has this code. Check it, or ask the person who sent it. Projects nobody opens for a long time are deleted.' })
  const tries = `join:${ip}`
  if (limited(tries, 15, 60_000, false)) return busy()
  const s = typeof m.code === 'string' ? q.access.get(m.code) : null
  if (!s) {
    limited(tries, 15, 60_000)
    return missing()
  }
  const isHost = typeof m.hostKey === 'string' && safeEqual(m.hostKey, s.host_key)
  const known = isHost || (typeof m.token === 'string' && safeEqual(m.token, s.token))
  if (s.password && !known) {
    if (!m.password) return send(ws, { t: 'error', code: 'password', message: 'This project needs a password.' })
    // counted before the check, so many tries at once don't slip through; taken back when it is right
    if (limited(tries, 15, 60_000)) return busy()
    if (!(await Bun.password.verify(m.password, s.password))) return send(ws, { t: 'error', code: 'password', message: 'That password is not right.' })
    const h = hits.get(tries)
    if (h && h.n > 0) h.n--
    if (gone()) return
  }
  const room = openRoom(m.code)
  if (!room) return missing()
  if (room.sockets.size >= LIMITS.people && !room.sockets.has(m.person)) return send(ws, { t: 'error', code: 'full', message: `This session is full (${LIMITS.people} people).` })
  room.enter(ws, m, isHost, false)
}

function onMessage(ws: Socket, m: ClientMessage): void {
  const d = ws.data
  if (m.t === 'ping') return send(ws, { t: 'pong', at: m.at })
  if (m.t === 'host' || m.t === 'join') {
    if (d.room || d.entering || !validPerson(m.person)) return
    d.entering = true
    enter(ws, m)
      .catch((e) => {
        console.error('[enter]', e)
        send(ws, { t: 'error', code: 'bad', message: 'The server could not process this.' })
      })
      .finally(() => (d.entering = false))
    return
  }
  const { room, person } = d
  if (!room || !person) return
  switch (m.t) {
    case 'op':
      return room.op(ws, m.seq, m.ops)
    case 'pres': {
      const p = cleanPresence(m.p)
      Object.assign(room.presence[person.id], p)
      return room.cast({ t: 'pres', id: person.id, p }, person.id)
    }
    case 'me':
      if (m.name !== undefined) person.name = cleanName(m.name)
      if (m.color !== undefined) person.color = room.color(m.color, person.id)
      return room.cast({ t: 'people', people: room.people() })
    case 'chat': {
      const text = typeof m.text === 'string' ? m.text.trim().slice(0, LIMITS.chatText) : ''
      if (!text || limited(`chat:${person.id}`, 30, 30_000)) return
      const msg = { by: person.id, name: person.name, color: person.color, text, at: Date.now() }
      const id = Number(q.addChat.run(room.code, JSON.stringify(msg)).lastInsertRowid)
      return room.cast({ t: 'chat', m: { ...msg, id } })
    }
  }
}

// ── server ────────────────────────────────────────────────────────────────────
/** Fingerprint of the running code: /health shows whether a deploy is the bundle you built (see README.md). */
const BUILD = new Bun.CryptoHasher('sha256').update((await Bun.file(import.meta.path).text()).trim()).digest('hex').slice(0, 16)
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, PUT, POST', 'Access-Control-Allow-Headers': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' }

const server = Bun.serve<Conn>({
  port: PORT,
  maxRequestBodySize: s3 ? 64 * 1024 : LIMITS.file,
  async fetch(req, srv) {
    const url = new URL(req.url)
    const ip = req.headers.get('x-real-ip') ?? srv.requestIP(req)?.address ?? '?'
    if (url.pathname === '/ws') {
      if (srv.upgrade(req, { data: { ip, room: null, person: null, entering: false, budget: 600, at: Date.now() } })) return undefined
      return new Response('WebSocket only', { status: 426 })
    }
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS })
    if (url.pathname === '/health') return Response.json({ ok: true, protocol: PROTOCOL, build: BUILD, sessions: rooms.size, storage: s3 ? 'bucket' : 'disk' }, { headers: CORS })
    if (url.pathname === '/files' && req.method === 'POST') {
      if (limited(`files:${ip}`, 3000, 60_000)) return Response.json({ error: 'Too many requests.' }, { status: 429, headers: CORS })
      const body = (await req.json().catch(() => null)) as FileRequest | null
      const r = body ? await files(body, url.origin) : { error: 'bad request' }
      return Response.json(r, { status: r.error ? 400 : 200, headers: CORS })
    }
    if (url.pathname === '/delete' && req.method === 'POST') {
      const r = await hostDelete((await req.json().catch(() => null)) as DeleteRequest | null, ip)
      return Response.json(r, { status: r.error ? 400 : 200, headers: CORS })
    }
    const blob = s3 ? null : BLOB.exec(url.pathname)
    if (blob) {
      const file = Bun.file(blobPath(blob[1]))
      if (req.method === 'PUT') await Bun.write(file, await req.arrayBuffer())
      else if (!(await file.exists())) return new Response('not found', { status: 404, headers: CORS })
      return new Response(req.method === 'PUT' ? null : file, { headers: CORS })
    }
    return new Response('ArkaneDAW collaboration server', { status: url.pathname === '/' ? 200 : 404 })
  },
  websocket: {
    maxPayloadLength: LIMITS.message,
    // a stalled client is dropped (and catches up when it reconnects) instead of filling our memory
    backpressureLimit: 64 * 1024 * 1024,
    closeOnBackpressureLimit: true,
    idleTimeout: 60,
    sendPings: true,
    message(ws, raw) {
      const d = ws.data
      const now = Date.now()
      d.budget = Math.min(600, d.budget + (now - d.at) * 0.3) - 1
      d.at = now
      if (d.budget < 0) return ws.close(4008, 'too many messages')
      try {
        onMessage(ws, JSON.parse(String(raw)) as ClientMessage)
      } catch (e) {
        console.error('[ws]', e)
        send(ws, { t: 'error', code: 'bad', message: 'The server could not process this.' })
      }
    },
    close(ws) {
      ws.data.room?.leave(ws)
    }
  }
})
console.log(`collaboration server on :${server.port} (data ${DATA}, files in ${s3 ? 'bucket' : 'disk'})`)

setInterval(() => {
  const now = Date.now()
  for (const [k, h] of hits) if (h.until < now) hits.delete(k)
  for (const { code } of q.expired.all(now - TTL_DAYS * DAY)) if (!rooms.get(code)?.sockets.size) void deleteSession(code)
}, 600_000)

for (const sig of ['SIGTERM', 'SIGINT'] as const)
  process.on(sig, () => {
    for (const r of rooms.values()) r.snapshot()
    db.close()
    process.exit(0)
  })
