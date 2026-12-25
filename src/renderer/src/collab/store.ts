// What the UI shows about the live session. The network side is session.ts; pointer positions, which change all the
// time, are in cursors.ts and never go through React.
import { create } from 'zustand'
import { PERSON_COLORS, type ChatMessage, type Person, type Presence } from './protocol'

export type FileState = { s: 'up' | 'down' | 'ready' | 'waiting' | 'error'; progress?: number; message?: string }

/** A live project this computer has been in: everything needed to open it again. */
export interface RecentSession {
  code: string
  name: string
  at: number
  /** we shared it */
  hostKey?: string
  /** lets us back in without the password */
  token?: string
  /** new people need a password; the password itself is only known on the host's computer */
  locked?: boolean
  password?: string
}

/** Joins / leaves shown between chat messages (not sent, not kept). */
export type ChatLine = ChatMessage | { note: string; at: number; color: string }

interface CollabState {
  status: 'off' | 'connecting' | 'live' | 'reconnecting'
  code: string | null
  you: Person | null
  /** everyone else */
  others: Person[]
  presence: Record<string, Omit<Presence, 'cur'>>
  chat: ChatLine[]
  unread: number
  chatOpen: boolean
  /** changes not confirmed by the server yet */
  unsaved: number
  /** round trip, ms */
  ping: number | null
  error: string | null
  /** the project with this code asked for a password */
  askPassword: string | null
  dialog: boolean
  files: Record<string, FileState>
  name: string
  color: string
  /** last opened first */
  recent: RecentSession[]
}

const read = <T,>(key: string, def: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? 'null') as T) ?? def
  } catch {
    return def
  }
}
export const remember = (key: string, value: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore */
  }
}
export const NAME_KEY = 'arkane.collab.name'
export const COLOR_KEY = 'arkane.collab.color'
export const RECENT_KEY = 'arkane.collab.recent'

const color = read<string>(COLOR_KEY, '')

export const useCollab = create<CollabState>(() => ({
  status: 'off',
  code: null,
  you: null,
  others: [],
  presence: {},
  chat: [],
  unread: 0,
  chatOpen: false,
  unsaved: 0,
  ping: null,
  error: null,
  askPassword: null,
  dialog: false,
  files: {},
  name: read<string>(NAME_KEY, ''),
  color: PERSON_COLORS.includes(color) ? color : PERSON_COLORS[Math.floor(Math.random() * PERSON_COLORS.length)],
  recent: read<RecentSession[]>(RECENT_KEY, [])
}))

/** A session is on (also while its connection is being restored). */
export const inSession = (): boolean => {
  const s = useCollab.getState().status
  return s === 'live' || s === 'reconnecting'
}
