// Messages between the app and the collaboration server (server/index.ts). Types and limits only.
import type { Op } from './ops'

export const PROTOCOL = 1

export const LIMITS = {
  /** one WebSocket message (a whole project when hosting) */
  message: 48 * 1024 * 1024,
  file: 250 * 1024 * 1024,
  sessionFiles: 2 * 1024 * 1024 * 1024,
  people: 12,
  chatText: 1000,
  chatHistory: 200,
  name: 24
}

/** Audio files that can be shared (what the app can decode). */
export const AUDIO_EXTS = ['wav', 'mp3', 'ogg', 'flac', 'aif', 'aiff', 'm4a', 'opus', 'webm']

/** One colour per person in a session, handed out by the server so no two people share one. */
export const PERSON_COLORS = ['#ff7a59', '#4cc9f0', '#c77dff', '#80ed99', '#ffd166', '#ff70a6', '#5b8def', '#2ec4b6', '#f4978e', '#b8e04a', '#e0aaff', '#9ad1d4']

export interface Person {
  id: string
  name: string
  color: string
  host: boolean
}

/** Where someone is and what they are working on. Everything is optional: null = nothing. */
export interface Presence {
  /** what the pointer is over; `s` = surface, `x`/`y` = position in that surface's own units (see cursors.ts) */
  cur: { s: string; x: number; y: number; c?: string } | null
  /** window in front */
  win: string | null
  pattern: string | null
  channels: string[]
  mixer: number | null
  /** playlist clips / piano-roll notes selected (capped) */
  sel: string[]
}

export interface ChatMessage {
  id: number
  by: string
  name: string
  color: string
  text: string
  at: number
}

export interface Batch {
  rev: number
  by: string
  seq: number
  ops: Op[]
}

export type ClientMessage =
  | { t: 'host'; v: number; person: string; name: string; color?: string; project: unknown }
  /** rev: what this client already has, to catch up without a full download; hostKey: proves it started the session */
  | { t: 'join'; v: number; code: string; person: string; name: string; color?: string; rev?: number; hostKey?: string }
  | { t: 'op'; seq: number; ops: Op[] }
  | { t: 'pres'; p: Partial<Presence> }
  | { t: 'me'; name?: string; color?: string }
  | { t: 'chat'; text: string }
  | { t: 'end' }
  | { t: 'ping'; at: number }

export type ServerMessage =
  | {
      t: 'welcome'
      code: string
      you: Person
      people: Person[]
      presence: Record<string, Presence>
      chat: ChatMessage[]
      rev: number
      /** last batch of yours the server has saved */
      seq: number
      /** secret for file transfers */
      token: string
      /** only to the person who started the session: lets them end it, also after a restart */
      hostKey?: string
      /** the whole project, or … */
      project?: unknown
      /** … only what changed since the rev you had */
      batches?: Batch[]
    }
  | { t: 'op'; rev: number; by: string; seq: number; ops: Op[] }
  | { t: 'ack'; rev: number; seq: number }
  | { t: 'people'; people: Person[] }
  | { t: 'pres'; id: string; p: Partial<Presence> }
  | { t: 'chat'; m: ChatMessage }
  | { t: 'ended' } // the host closed the session for everyone
  | { t: 'error'; code: 'no-session' | 'full' | 'version' | 'busy' | 'too-big' | 'bad' | 'replaced'; message: string }
  | { t: 'pong'; at: number }

/** POST /files { code, token, op, hash, ext } → where to send / fetch an audio file. */
export type FileRequest = { code: string; token: string; op: 'put' | 'get' | 'done'; hash: string; ext: string; size?: number }
export type FileReply = { url?: string; have?: boolean; error?: string }

/** Codes read well aloud: no 0/O, 1/I/L, U. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ'
export const CODE_LENGTH = 8
/** What someone typed or pasted → the bare code, or null. */
export function parseCode(text: string): string | null {
  const c = text.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return c.length === CODE_LENGTH && [...c].every((x) => CODE_ALPHABET.includes(x)) ? c : null
}
export const showCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`
