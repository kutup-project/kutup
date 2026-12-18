// A collaborative file's saved states (docs/plans/drive-source.md, "3d"): what
// `openCollabSession` and its `SnapshotTrigger` load, save and claim, whatever
// stores them. An implementation is bound to one file when it is made, so
// nothing here names keys, key generations or where the calls go: Kutup's is
// `kutupStates` (sealed, with the file's next metadata naming each state);
// the editors make theirs from their `DocumentStore`.

/** Where a saved state stands in the relay's log, under which document key. */
export interface StatePosition {
  seq: number
  docKeyId: number
}

export interface SaveStateOptions {
  label?: string
  keepForever?: boolean
  /**
   * The log position the state covers: every frame through `position.seq`
   * is in it. The server trims its log to that point, and whoever opens the
   * state resumes after it. Take it when the state is encoded: a position
   * past what the state holds drops the frames in between for good.
   */
  position: StatePosition
}

export interface CollabStates {
  /** The newest saved state and the log position it covers; null when never saved. An empty `state`: saved, but holding nothing. */
  loadState(): Promise<{ state: Uint8Array; seq: number } | null>
  /** A saved version's state (a restore). */
  loadStateAt(versionId: string): Promise<Uint8Array>
  /** Stores `state` as a new version; its id and the position the server recorded (never past its log's head). */
  saveState(state: Uint8Array, opts: SaveStateOptions): Promise<{ id: string; seqAtSnapshot: number }>
  /** The newest version's id (a named save of unchanged content names it); null when there is none. */
  newestVersionId(): Promise<string | null>
  labelVersion(versionId: string, patch: { label: string; keepForever: boolean }): Promise<void>
  /**
   * Whether this tab seeds a never-saved file's first content: true only for
   * the first to ask, ever (every later caller, in any tab, gets false and
   * waits for the relay to bring the content).
   */
  claimSeed(): Promise<boolean>
  /** Whether a failed save means the storage is full (autosave stops and says so). */
  isQuotaExceeded(error: unknown): boolean
}
