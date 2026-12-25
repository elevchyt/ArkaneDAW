// Live Collaboration dialog: host the open project or join someone's session, then see who is here and leave.
import { useEffect, useState } from 'react'
import { Check, CloudUpload, Copy, Crown, HardDriveDownload, LocateFixed, TriangleAlert, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { host } from '@/platform'
import { fmtBytes } from '@/packs/progress'
import { getPack, packForPlugin } from '@/packs/registry'
import { usePacks } from '@/packs/store'
import { isUsable } from '@/packs/status'
import { packsSupported } from '@/packs/paths'
import { isExternalPluginId, parsePluginId, useVstCatalog } from '@/audio/vst'
import { hasPluginFile } from '@/audio/vst/catalog'
import { useProject } from '@/store/project'
import { useUI } from '@/store/ui'
import { copyText, DlgButton, FlDialog } from '@/system/FlDialog'
import { confirmAction } from '@/system/ConfirmDialog'
import { confirmUnsaved } from '@/system/UnsavedDialog'
import { commands } from '@/shell/commands'
import { uploadSize } from './files'
import { parseCode, PERSON_COLORS, showCode, LIMITS, type Person } from './protocol'
import { endSession, forgetRecent, goToPerson, hostSession, joinSession, leaveSession, setProfile } from './session'
import { SaveState } from './SaveState'
import { useCollab } from './store'

const close = (): void => useCollab.setState({ dialog: false, error: null })
const field = 'h-[24px] rounded-[2px] bg-fl-well px-2 text-[11px] text-fl-text outline-none fl-inset placeholder:text-fl-dim/60 focus:shadow-[inset_0_0_0_1px_#7d8f99]'

export function CollabDialog() {
  const open = useCollab((s) => s.dialog)
  const status = useCollab((s) => s.status)
  const live = status === 'live' || status === 'reconnecting'
  if (!open) return null
  return (
    <FlDialog
      open
      onClose={close}
      width={live ? 470 : 620}
      title="Live Collaboration"
      label="Live Collaboration"
      footer={
        live ? (
          <LiveFooter />
        ) : (
          <>
            <div className="flex-1" />
            <DlgButton onClick={close} disabled={status === 'connecting'}>
              Close
            </DlgButton>
          </>
        )
      }
    >
      {live ? <LiveView /> : <StartView />}
    </FlDialog>
  )
}

function Profile() {
  const name = useCollab((s) => s.name)
  const color = useCollab((s) => s.color)
  const you = useCollab((s) => s.you)
  const taken = useCollab((s) => s.others.map((p) => p.color).join())
  const [draft, setDraft] = useState(name)
  const mine = you?.color ?? color
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <label className="flex items-center gap-2">
        <span className="text-fl-dim">Your name</span>
        <input
          className={cn(field, 'w-[150px]')}
          value={draft}
          maxLength={LIMITS.name}
          placeholder="Guest"
          onChange={(e) => {
            setDraft(e.target.value)
            if (!you) setProfile({ name: e.target.value })
          }}
          onBlur={() => you && draft.trim() && draft !== you.name && setProfile({ name: draft })}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      </label>
      <div className="flex items-center gap-2">
        <span className="text-fl-dim">Your color</span>
        <span className="flex gap-[5px]">
          {PERSON_COLORS.map((c) => {
            const used = taken.includes(c)
            return (
              <button
                key={c}
                type="button"
                disabled={used}
                title={used ? 'Used by someone else in the session' : 'Use this color'}
                onClick={() => setProfile({ color: c })}
                className="h-[14px] w-[14px] rounded-full disabled:opacity-20"
                style={{ background: c, boxShadow: c === mine ? '0 0 0 2px #353f44, 0 0 0 3.5px #fff' : undefined }}
              />
            )
          })}
        </span>
      </div>
    </div>
  )
}

function Note({ icon, children, warn }: { icon: React.ReactNode; children: React.ReactNode; warn?: boolean }) {
  return (
    <div className={cn('flex gap-2 rounded-[3px] px-2 py-1.5 leading-[1.5]', warn ? 'bg-[#4a3b23] text-[#ffd9a0]' : 'bg-[#2b3337]')}>
      <span className="mt-[2px] shrink-0">{icon}</span>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

function StartView() {
  const name = useProject((s) => s.project.name)
  const status = useCollab((s) => s.status)
  const error = useCollab((s) => s.error)
  const recent = useCollab((s) => s.recent)
  const [doing, setDoing] = useState<'host' | 'join' | null>(null)
  const [size, setSize] = useState<{ count: number; bytes: number; missing: number } | null>(null)
  const [text, setText] = useState('')
  const code = parseCode(text)
  const busy = status === 'connecting'
  useEffect(() => void uploadSize().then(setSize, () => {}), [])

  const start = async () => {
    setDoing('host')
    await hostSession()
    setDoing(null)
  }
  const join = async (c: string) => {
    if (busy || !(await confirmUnsaved('joining the session'))) return
    setDoing('join')
    if (!(await joinSession(c))) close()
    setDoing(null)
  }
  const box = 'flex min-w-0 flex-col gap-2 rounded-[3px] border border-[#262e32] bg-[#3a454b] p-2.5'
  const main = 'h-[26px] rounded-[3px] border border-[#1e2427] bg-fl-orange px-3 font-semibold text-[#1b1f22] fl-bevel enabled:hover:brightness-110 disabled:opacity-40'
  return (
    <div className="flex flex-col gap-2.5 p-1">
      <p className="leading-[1.5]">Work on the same project with other people at the same time. You see each other&apos;s pointers and changes as they happen, and everyone plays the song on their own.</p>
      <Profile />
      {error && (
        <Note warn icon={<TriangleAlert size={13} />}>
          {error}
        </Note>
      )}
      <div className="grid gap-2.5 sm:grid-cols-2">
        <section className={box}>
          <h3 className="text-[12px] font-semibold text-white">Start a session</h3>
          <p className="leading-[1.5]">
            Open <b className="text-white">{name}</b> to others. You get an invite code to send them.
          </p>
          <Note icon={<CloudUpload size={13} className="text-fl-orange" />}>
            <b className="text-white">Your project will be uploaded.</b> For this to work, the project
            {size?.count ? ` and its ${size.count === 1 ? 'audio file' : `${size.count} audio files`} (${fmtBytes(size.bytes)})` : ''} must be stored on ArkaneDAW&apos;s cloud. Anyone with the code can open, change and download it. It is deleted when you
            end the session, or after 30 days without anyone in it.
          </Note>
          {!!size?.missing && (
            <Note warn icon={<TriangleAlert size={13} />}>
              {size.missing === 1 ? 'One audio file is' : `${size.missing} audio files are`} missing on this computer, so the others won&apos;t hear {size.missing === 1 ? 'it' : 'them'}.
            </Note>
          )}
          <div className="flex-1" />
          <button type="button" className={main} disabled={busy} onClick={() => void start()} data-primary>
            {doing === 'host' ? 'Uploading the project…' : 'Upload and get an invite code'}
          </button>
        </section>
        <section className={box}>
          <h3 className="text-[12px] font-semibold text-white">Join a session</h3>
          <p className="leading-[1.5]">Enter the code you were sent. The shared project opens in place of the one you have open, and audio you add to it is uploaded for the others.</p>
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              if (code) void join(code)
            }}
          >
            <input
              className={cn(field, 'h-[26px] min-w-0 flex-1 text-center font-mono text-[14px] uppercase tracking-[2px]')}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="XXXX-XXXX"
              aria-label="Invite code"
              spellCheck={false}
              maxLength={24}
            />
            <button type="submit" className={main} disabled={!code || busy}>
              {doing === 'join' ? 'Joining…' : 'Join'}
            </button>
          </form>
          {text.replace(/[^a-z0-9]/gi, '').length >= 8 && !code && <span className="text-[10px] text-[#ffb3ab]">That is not a valid code. Codes have 8 letters and numbers.</span>}
          {recent.length > 0 && (
            <div className="flex flex-col gap-px">
              <span className="text-[10px] text-fl-dim">Recent sessions</span>
              {recent.map((r) => (
                <div key={r.code} className="group flex h-[22px] items-center gap-1.5 rounded-[2px] pl-1.5 hover:bg-white/5">
                  <button type="button" disabled={busy} className="flex min-w-0 flex-1 items-center gap-1.5 text-left" title="Join again" onClick={() => void join(r.code)}>
                    <span className="min-w-0 flex-1 truncate">{r.name}</span>
                    {r.hostKey && <Crown size={10} className="shrink-0 text-[#ffd166]" aria-label="You host this session" />}
                    <span className="shrink-0 font-mono text-[10px] text-fl-dim">{showCode(r.code)}</span>
                  </button>
                  <button type="button" className="grid h-[18px] w-[18px] shrink-0 place-items-center text-fl-dim hover:text-white" title="Remove from this list" onClick={() => forgetRecent(r.code)}>
                    <X size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-center gap-2">
      <span className="select-text rounded-[3px] bg-fl-well px-3 py-1 font-mono text-[20px] tracking-[3px] text-[#e9f3ff] fl-inset" data-code>
        {showCode(code)}
      </span>
      <button
        type="button"
        data-primary
        onClick={() =>
          void copyText(showCode(code)).then((ok) => {
            if (!ok) return
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }
        className="flex h-[26px] items-center gap-1.5 rounded-[3px] border border-[#1e2427] bg-fl-orange px-3 font-semibold text-[#1b1f22] fl-bevel hover:brightness-110"
      >
        {copied ? <Check size={12} /> : <Copy size={12} />}
        {copied ? 'Copied' : 'Copy the code'}
      </button>
    </div>
  )
}

function PersonRow({ p, you }: { p: Person; you?: boolean }) {
  const at = useCollab((s) => s.presence[p.id])
  const pattern = useProject((s) => s.project.patterns.find((x) => x.id === at?.pattern)?.name)
  const channel = useProject((s) => (at?.channels.length === 1 ? s.project.channels.find((c) => c.id === at.channels[0])?.name : undefined))
  return (
    <div className="flex h-[24px] items-center gap-2 rounded-[2px] px-1.5 hover:bg-white/5">
      <span className="h-[10px] w-[10px] shrink-0 rounded-full" style={{ background: p.color }} />
      <span className="truncate text-white">{p.name}</span>
      {you && <span className="text-fl-dim">you</span>}
      {p.host && <Crown size={11} className="shrink-0 text-[#ffd166]" aria-label="Host" />}
      <span className="min-w-0 flex-1 truncate text-right text-[10px] text-fl-dim">{!you && [pattern, channel].filter(Boolean).join(' · ')}</span>
      {!you && (
        <button
          type="button"
          className="flex h-[18px] shrink-0 items-center gap-1 rounded-[2px] bg-[#46525a] px-1.5 text-[10px] hover:bg-[#515e66]"
          title={`Open what ${p.name} is working on`}
          onClick={() => {
            goToPerson(p)
            close()
          }}
        >
          <LocateFixed size={10} /> Go to
        </button>
      )}
    </div>
  )
}

/** Plugins and sound libraries the project uses that this computer doesn't have. */
function useMissing(): string[] {
  const project = useProject((s) => s.project)
  const packs = usePacks((s) => s.status)
  useVstCatalog((s) => s.entries)
  if (!host) return []
  const ids = new Set([...project.channels.map((c) => c.plugin?.pluginId), ...project.mixer.flatMap((t) => t.slots.map((x) => x?.plugin.pluginId))])
  const out = new Set<string>()
  for (const id of ids) {
    if (!id) continue
    if (isExternalPluginId(id)) {
      if (!hasPluginFile(id)) out.add((parsePluginId(id)?.path ?? id).split(/[\\/]/).filter(Boolean).pop()!.replace(/\.(vst3|clap|so)$/i, ''))
      continue
    }
    const pack = packsSupported() ? packForPlugin(id) : undefined
    if (pack && packs[pack.id]?.state !== 'unknown' && !isUsable(packs[pack.id])) out.add(`${getPack(pack.id)?.name ?? pack.id} (sound library)`)
  }
  return [...out]
}

function LiveView() {
  const code = useCollab((s) => s.code)!
  const you = useCollab((s) => s.you)
  const others = useCollab((s) => s.others)
  const ping = useCollab((s) => s.ping)
  const files = useCollab((s) => s.files)
  const missing = useMissing()
  const moving = Object.values(files).filter((f) => f.s === 'up' || f.s === 'down').length
  const failed = Object.values(files).filter((f) => f.s === 'error').length
  return (
    <div className="flex flex-col gap-3 p-1">
      <div className="flex flex-col gap-1.5">
        <span>Send this code to the people you want here:</span>
        <CopyCode code={code} />
      </div>
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center text-[10px] text-fl-dim">
          <span className="flex-1">
            In this session ({others.length + 1} of {LIMITS.people})
          </span>
          {ping !== null && <span title="Time for a change to reach the server and come back">{ping} ms</span>}
        </div>
        {you && <PersonRow p={you} you />}
        {others.map((p) => (
          <PersonRow key={p.id} p={p} />
        ))}
      </div>
      <Profile />
      <div className="flex flex-col gap-1.5 rounded-[3px] bg-[#2b3337] px-2.5 py-2 leading-[1.5]">
        <SaveState long />
        {(moving > 0 || failed > 0) && (
          <span className="text-[10px] text-[#d6dde0]">
            {moving > 0 && `${moving} audio ${moving === 1 ? 'file is' : 'files are'} still being transferred. `}
            {failed > 0 && `${failed} could not be transferred: see Session samples in the browser.`}
          </span>
        )}
        <ul className="list-disc pl-4 text-[10px] text-[#c3ccd0]">
          <li>There is nothing to save and no versions to merge: everyone always has the same project.</li>
          <li>Work on different things or the same pattern at once. If two people turn the same knob, the last one wins.</li>
          <li>Undo only takes back your own changes.</li>
          <li>Playback, zoom and windows are yours alone.</li>
        </ul>
      </div>
      {missing.length > 0 && (
        <Note warn icon={<TriangleAlert size={13} />}>
          This project uses {missing.join(', ')}, which {missing.length === 1 ? "isn't" : "aren't"} installed on this computer. You won&apos;t hear {missing.length === 1 ? 'it' : 'them'}, but the others will.
        </Note>
      )}
    </div>
  )
}

function LiveFooter() {
  const you = useCollab((s) => s.you)
  const leave = () => {
    leaveSession()
    close()
    useUI.getState().setHint('You left the session. The project is still open here.')
  }
  const end = async () => {
    const ok = await confirmAction({
      title: 'End the session',
      message: 'End the session for everyone and delete the project from the cloud?',
      detail: 'This cannot be undone. The project stays open for everyone who is here now, so they can save a copy.',
      confirmLabel: 'End session'
    })
    if (!ok) return
    endSession()
    close()
  }
  return (
    <>
      {host && (
        <button type="button" onClick={commands.saveLocalCopy} className="flex h-6 items-center gap-1.5 rounded-[3px] border border-[#1e2427] bg-[#46525a] px-3 text-[11px] fl-bevel hover:bg-[#515e66]" title="Save the project and all its audio on this computer">
          <HardDriveDownload size={12} /> Save a local copy...
        </button>
      )}
      <div className="flex-1" />
      {you?.host && <DlgButton onClick={() => void end()}>End for everyone...</DlgButton>}
      <DlgButton onClick={leave} title="The session goes on for the others. You can come back with the same code.">
        Leave
      </DlgButton>
      <DlgButton onClick={close}>Close</DlgButton>
    </>
  )
}
