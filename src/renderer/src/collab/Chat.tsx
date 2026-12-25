// Session chat, bottom right of the window. Only there while a live session is on.
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, MessageCircle, SendHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { LIMITS, type ChatMessage } from './protocol'
import { sendChat } from './session'
import { useCollab } from './store'

const setOpen = (chatOpen: boolean): void => useCollab.setState({ chatOpen, unread: 0 })
const time = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

export function Chat() {
  const on = useCollab((s) => s.status === 'live' || s.status === 'reconnecting')
  const open = useCollab((s) => s.chatOpen)
  if (!on) return null
  return (
    <div className="fixed bottom-2 right-2 z-[46] flex flex-col items-end gap-1.5 text-[11px] text-fl-text" data-cur="chat">
      {open ? <Panel /> : <Closed />}
    </div>
  )
}

function Closed() {
  const unread = useCollab((s) => s.unread)
  const last = useCollab((s) => s.chat[s.chat.length - 1])
  const [peek, setPeek] = useState<ChatMessage | null>(null)
  const count = useRef(unread)
  // a new message shows next to the button for a few seconds
  useEffect(() => {
    const more = unread > count.current
    count.current = unread
    if (!more || !last || 'note' in last) return
    setPeek(last)
    const t = setTimeout(() => setPeek(null), 6000)
    return () => clearTimeout(t)
  }, [unread, last])
  return (
    <>
      {peek && (
        <button onClick={() => setOpen(true)} className="max-w-[240px] rounded-[4px] border border-[#1b2124] bg-[#2b3337] px-2 py-1 text-left shadow-[0_4px_16px_rgba(0,0,0,.5)]">
          <b style={{ color: peek.color }}>{peek.name}</b> <span className="break-words">{peek.text.length > 120 ? `${peek.text.slice(0, 120)}…` : peek.text}</span>
        </button>
      )}
      <button
        onClick={() => setOpen(true)}
        title="Session chat"
        className="relative flex h-[28px] items-center gap-1.5 rounded-[14px] border border-[#1b2124] bg-[#46525a] px-3 shadow-[0_3px_12px_rgba(0,0,0,.45)] fl-bevel hover:bg-[#53616a]"
      >
        <MessageCircle size={14} />
        Chat
        {unread > 0 && <span className="absolute -right-1 -top-1.5 grid h-[16px] min-w-[16px] place-items-center rounded-full bg-fl-orange px-1 text-[9px] font-bold text-[#1b1f22]">{unread > 99 ? '99+' : unread}</span>}
      </button>
    </>
  )
}

function Panel() {
  const chat = useCollab((s) => s.chat)
  const you = useCollab((s) => s.you)
  const live = useCollab((s) => s.status === 'live')
  const [text, setText] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const stick = useRef(true)
  useEffect(() => input.current?.focus(), [])
  useEffect(() => {
    const el = list.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [chat])
  const submit = () => {
    if (!text.trim() || !sendChat(text.trim())) return
    stick.current = true
    setText('')
  }
  return (
    <div className="flex h-[340px] max-h-[calc(100vh-90px)] w-[270px] flex-col overflow-hidden rounded-[4px] border border-[#11161a] bg-fl-panel shadow-[0_8px_30px_rgba(0,0,0,.6)]">
      <button onClick={() => setOpen(false)} title="Hide the chat" className="flex h-[24px] shrink-0 items-center gap-1.5 bg-fl-title-active px-2 text-[#eef2f4]">
        <MessageCircle size={12} />
        <span className="flex-1 text-left font-medium">Session chat</span>
        <ChevronDown size={13} />
      </button>
      <div
        ref={list}
        className="min-h-0 flex-1 select-text overflow-y-auto bg-[#2b3337] px-2 py-1.5"
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30
        }}
      >
        {!chat.length && <div className="px-2 py-8 text-center text-fl-dim">No messages yet. Everyone in the session can read what you write here.</div>}
        {chat.map((m, i) => {
          if ('note' in m)
            return (
              <div key={`n${i}`} className="flex items-center gap-1.5 py-1 text-[10px] text-fl-dim">
                <span className="h-[6px] w-[6px] rounded-full" style={{ background: m.color }} />
                {m.note}
              </div>
            )
          const before = chat[i - 1]
          const same = before && !('note' in before) && before.by === m.by && m.at - before.at < 120_000
          return (
            <div key={m.id} className={cn('leading-[1.4]', !same && i > 0 && 'mt-1.5')}>
              {!same && (
                <div className="flex items-baseline gap-1.5">
                  <b style={{ color: m.color }}>
                    {m.name}
                    {m.by === you?.id ? ' (you)' : ''}
                  </b>
                  <span className="text-[9px] text-fl-dim">{time(m.at)}</span>
                </div>
              )}
              <div className="whitespace-pre-wrap break-words">{m.text}</div>
            </div>
          )
        })}
      </div>
      <div className="flex shrink-0 items-end gap-1 border-t border-[#232b2f] bg-fl-panel-2 p-1.5">
        <textarea
          ref={input}
          rows={Math.min(4, Math.max(1, text.split('\n').length, Math.ceil(text.length / 36)))}
          value={text}
          maxLength={LIMITS.chatText}
          placeholder={live ? 'Write a message' : 'Reconnecting…'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // keep Space, F-keys… from reaching the app's shortcuts
            e.stopPropagation()
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
            if (e.key === 'Escape') setOpen(false)
          }}
          className="min-w-0 flex-1 resize-none rounded-[2px] bg-fl-well px-1.5 py-[5px] text-[11px] leading-[14px] text-fl-text outline-none fl-inset placeholder:text-fl-dim/70"
        />
        <button onClick={submit} disabled={!live || !text.trim()} title="Send (Enter)" className="grid h-[24px] w-[26px] shrink-0 place-items-center rounded-[3px] border border-[#1e2427] bg-fl-orange text-[#1b1f22] fl-bevel disabled:opacity-40">
          <SendHorizontal size={13} />
        </button>
      </div>
    </div>
  )
}
