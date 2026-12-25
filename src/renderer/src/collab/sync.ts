// One client's side of the sync. Pure (no network, no stores), so it can be tested against simulated bad networks.
//
//   confirmed = the project as the server has it (plus this computer's own fields, see isLocal in ops.ts)
//   view      = confirmed + my changes the server hasn't confirmed yet. This is what is on screen.
//
// My edits show up immediately; someone else's change goes into `confirmed` and my unconfirmed ones are put back on
// top. Once everything is confirmed, view and confirmed are equal, for everyone.
import { applyOps, compact, diffProject, isLocal, localOps, reconcile, sharedOps, type Op } from './ops'
import type { Batch } from './protocol'

export class SyncDoc<T extends object> {
  private confirmed: T
  /** sent, not confirmed */
  private sent: { seq: number; ops: Op[] }[] = []
  /** not sent yet */
  private queue: Op[] = []
  private seq = 0

  constructor(
    public view: T,
    public rev: number
  ) {
    this.confirmed = view
  }

  /** Number of my changes that aren't safe on the server yet. */
  get unsaved(): number {
    return this.sent.length + (this.queue.length ? 1 : 0)
  }

  /** The project on screen changed. Returns true when there is something to send. */
  local(next: T): boolean {
    if (next === this.view) return false
    const ops = diffProject(this.view, next)
    this.view = next
    const own = localOps(ops)
    if (own.length) this.confirmed = applyOps(this.confirmed, own)
    const shared = ops.filter((op) => !((op.k === 'set' || op.k === 'unset') && isLocal(op.p)))
    if (shared.length) this.queue = compact([...this.queue, ...shared])
    this.settle()
    return shared.length > 0
  }

  /** Everything not sent yet, as one batch. */
  take(): { seq: number; ops: Op[] } | null {
    if (!this.queue.length) return null
    const b = { seq: ++this.seq, ops: this.queue }
    this.queue = []
    this.sent.push(b)
    return { seq: b.seq, ops: sharedOps(b.ops) }
  }

  /** The server saved my batches up to `seq`. */
  ack(rev: number, seq: number): void {
    while (this.sent.length && this.sent[0].seq <= seq) this.confirmed = applyOps(this.confirmed, this.sent.shift()!.ops)
    this.rev = Math.max(this.rev, rev)
    this.rebase()
  }

  /** Someone else's batch. */
  remote(rev: number, ops: Op[]): void {
    this.confirmed = applyOps(this.confirmed, sharedOps(ops))
    this.rev = rev
    this.rebase()
  }

  /**
   * Back after a lost connection. `have` = my last batch that did arrive; then either the batches I missed (mine
   * included, in order) or the whole project. Returns what has to be sent again.
   */
  resume(me: string, have: number, missed: { batches: Batch[] } | { project: T; rev: number }): { seq: number; ops: Op[] }[] {
    if ('batches' in missed) {
      for (const b of missed.batches) {
        if (b.rev <= this.rev) continue
        if (b.by === me) this.ack(b.rev, b.seq)
        else this.remote(b.rev, b.ops)
      }
    } else {
      this.sent = this.sent.filter((b) => b.seq > have)
      this.confirmed = applyOps(missed.project, localOps(diffProject(missed.project, this.view)))
      this.rev = missed.rev
      this.rebase()
    }
    this.sent = this.sent.filter((b) => b.seq > have)
    return this.sent.map((b) => ({ seq: b.seq, ops: sharedOps(b.ops) }))
  }

  private rebase(): void {
    let v = this.confirmed
    for (const b of this.sent) v = applyOps(v, b.ops)
    if (this.queue.length) v = applyOps(v, this.queue)
    this.view = reconcile(this.view, v)
    this.settle()
  }

  /** Nothing pending: share one object, so later comparisons are instant. */
  private settle(): void {
    if (!this.unsaved && this.confirmed !== this.view) this.confirmed = this.view = reconcile(this.view, this.confirmed)
  }
}
