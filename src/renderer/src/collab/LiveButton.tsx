// Toolbar button that opens the Live Collaboration dialog; shows who is here while a session is on.
import { Users } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useUI } from '@/store/ui'
import { useCollab } from './store'

export function LiveButton() {
  const status = useCollab((s) => s.status)
  const you = useCollab((s) => s.you)
  const others = useCollab((s) => s.others)
  const open = useCollab((s) => s.dialog)
  const on = status === 'live' || status === 'reconnecting'
  const people = you ? [you, ...others] : others
  const title = !on
    ? 'Live Collaboration: work on this project with others in real time'
    : status === 'reconnecting'
      ? 'Live Collaboration: reconnecting'
      : `Live Collaboration: ${people.map((p) => p.name).join(', ')}`
  return (
    <>
      <span className="mx-1 h-[20px] w-px bg-[#1f2629] shadow-[1px_0_0_rgba(255,255,255,.09)]" aria-hidden />
      <button
        title={title}
        onMouseEnter={() => useUI.getState().setHint(title)}
        onClick={() => useCollab.setState({ dialog: true })}
        className={cn(
          'flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[3px] border border-[#20272a] px-2 text-[11px] fl-bevel',
          on ? 'bg-[#33493a] text-[#d9f5c4] hover:bg-[#3b5543]' : 'bg-[#46525a] text-[#d3dade] hover:bg-[#53616a]',
          open && !on && 'bg-[#53616a]'
        )}
      >
        <Users size={14} className={cn('shrink-0', !on && 'text-fl-orange')} />
        {on ? (
          <>
          <span className="font-semibold min-[1580px]:hidden">{people.length}</span>
          <span className="flex items-center max-[1579px]:hidden">
            {people.slice(0, 5).map((p, i) => (
              <span
                key={p.id}
                className="grid h-[16px] w-[16px] place-items-center rounded-full text-[9px] font-bold uppercase leading-none text-[#14191b]"
                style={{ background: p.color, marginLeft: i ? -4 : 0, boxShadow: '0 0 0 1.5px #33493a', opacity: status === 'live' ? 1 : 0.5 }}
              >
                {p.name.slice(0, 1)}
              </span>
            ))}
            {people.length > 5 && <span className="pl-1 text-[10px]">+{people.length - 5}</span>}
          </span>
          </>
        ) : (
          // the toolbar is full on smaller windows: the icon and its tooltip are enough there
          <span className="max-[1579px]:hidden">Live Collaboration</span>
        )}
      </button>
    </>
  )
}
