// Client-side snapshot trigger.
//
// Snapshots are produced when ANY of:
//   1. 30s of editor idleness has passed AND >= 1 update has accumulated.
//   2. >= 200 updates have accumulated since the last snapshot (hard ceiling).
//   3. forceSave() is called (explicit "Save version" button).
//
// On snapshot: the current Yjs state (Y.encodeStateAsUpdateV2), with the log
// position it covers taken at the same moment, goes to `states.saveState`
// (Kutup's: sealed, stored in one request with the file's next metadata
// naming it, the log trimmed to that position; `kutupStates`).
// A named version of unchanged content labels the latest version instead.
//
// See docs/superpowers/specs/2026-05-04-collab-edit-design.md §9.

import * as Y from 'yjs'
import type { CollabStates, StatePosition } from './states'

const IDLE_MS = 30_000
const HARD_CEILING = 200

export interface SnapshotOpts {
  ydoc: Y.Doc
  /** Where states are stored (`saveState`, and `newestVersionId` / `labelVersion` to name one). */
  states: Pick<CollabStates, 'saveState' | 'newestVersionId' | 'labelVersion' | 'isQuotaExceeded'>
  /** Where the document is in the relay's log now: what a state encoded now covers. */
  getPosition: () => StatePosition
  /** Optional: invoked when a snapshot fails. The caller decides whether
   *  to surface a toast. A full storage (`states.isQuotaExceeded`)
   *  additionally disarms the trigger (see disarmed flag). */
  onError?: (err: unknown) => void
  /** After a version is recorded: its id, and whether someone asked for it
   *  (Save / Save version) rather than autosave. Drive redraws the
   *  thumbnail from here. */
  onSnapshot?: (versionId: string, explicit: boolean) => void
}

export class SnapshotTrigger {
  private updatesSince = 0
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  /** The save under way, if any: one at a time. */
  private running: Promise<unknown> | null = null
  // Set once the storage is full (a 413 in Kutup). Subsequent updates won't schedule autosave;
  // only destroy() (page reload / navigation) clears it. Prevents the
  // "toast every IDLE_MS" UX a quota-exceeded user would otherwise hit.
  private disarmed = false
  /** The newest version this tab knows of (named in place when unchanged). */
  private latestVersionId: string | null = null

  constructor(private readonly opts: SnapshotOpts) {
    opts.ydoc.on('update', this.onUpdate)
  }

  /** Tear down listeners. Call from the editor's cleanup. */
  destroy(): void {
    this.opts.ydoc.off('update', this.onUpdate)
    if (this.idleTimer != null) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  /**
   * A save someone asked for: after the one under way, if any, never dropped.
   * Whether everything up to now is stored (false: the storage is full, which
   * `onError` was told); other failures throw.
   */
  async forceSave(label?: string, keepForever = false): Promise<boolean> {
    while (this.running) await this.running.catch(() => undefined)
    return this.snapshot(label, keepForever, true)
  }

  private onUpdate = () => {
    if (this.disarmed) return
    this.updatesSince++
    if (this.idleTimer != null) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => this.snapshot(), IDLE_MS)
    if (this.updatesSince >= HARD_CEILING) {
      this.snapshot()
    }
  }

  private async snapshot(label?: string, keepForever = false, explicit = false): Promise<boolean> {
    if (this.running) return false
    if (this.disarmed && !label) return false // a named save can still try; autosave can't.
    if (this.updatesSince === 0 && !label) return true // nothing to do (unless named)
    const run = this.store(label, keepForever, explicit)
    this.running = run
    try {
      return await run
    } finally {
      this.running = null
    }
  }

  private async store(label: string | undefined, keepForever: boolean, explicit: boolean): Promise<boolean> {
    try {
      // Naming unchanged content names the version that already holds it
      // (a pointer, as CryptPad's snapshots are) rather than storing a copy.
      if (this.updatesSince === 0 && label) {
        const latest = this.latestVersionId ?? (await this.opts.states.newestVersionId())
        if (latest) {
          await this.opts.states.labelVersion(latest, { label, keepForever })
          this.opts.onSnapshot?.(latest, explicit)
          return true
        }
      }
      // The state and the position it covers, read together: frames
      // applied after this are not in it.
      const position = this.opts.getPosition()
      const covered = this.updatesSince
      const stateUpdate = Y.encodeStateAsUpdateV2(this.opts.ydoc)
      const recorded = await this.opts.states.saveState(stateUpdate, { label, keepForever, position })
      this.latestVersionId = recorded.id

      // Edits made while it was being stored are not in it.
      this.updatesSince -= covered
      this.opts.onSnapshot?.(recorded.id, explicit)
      return true
    } catch (err) {
      const full = this.opts.states.isQuotaExceeded(err)
      if (full) {
        this.disarmed = true
      }
      this.opts.onError?.(err)
      // Don't re-throw on a full storage — the caller has been notified
      // via onError and we don't want to fire an unhandled rejection from
      // the unawaited setTimeout in onUpdate. Other errors propagate so
      // explicit forceSave callers can react.
      if (!full) {
        throw err
      }
      return false
    }
  }
}
