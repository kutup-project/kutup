// How a live editing session seals, opens and trusts its frames, and who this
// tab is in the room (docs/plans/drive-source.md, "3e"): whatever does it. An
// implementation is bound to one file when it is made, as `CollabStates` is,
// so nothing here names keys, key generations or where the calls go. Kutup's
// is `kutupCrypto` (frames sealed under the file key and signed by this
// sign-in's device, senders checked against their account's manifest).
//
// The relay's wire protocol (`CollabTransport`, the log positions, the
// sequence prefix in `identity`) is the same whoever implements this.

/** This tab as a sender: a device of an account, as the room's peer list names it. */
export interface CollabSender {
  /** The account the relay names in front of each delivered frame. */
  readonly account: string
  /** The device within the account (the tabs of one browser share it). */
  readonly deviceId: number
}

/** A frame to seal. */
export interface OutgoingFrame {
  /** `KIND` in `envelope`. */
  kind: number
  plaintext: Uint8Array
  /** This tab's next sender sequence (see `randomSenderSeqPrefix`). */
  sequence: bigint
  /** The document key the relay named in its hello. */
  docKeyId: number
}

/** A frame as opened: who sent it and what it says. */
export interface OpenedFrame {
  /** The sender's account, as the relay delivered it. */
  sender: string
  /** The sender's device within its account (`peerKey(sender, deviceId)`). */
  deviceId: number
  kind: number
  sequence: bigint
  plaintext: Uint8Array
}

/** What to do with a delivered frame. */
export type FrameVerdict =
  /** Apply it. */
  | 'take'
  /** Proven not its sender's: dropped; the editor may move past it. */
  | 'forged'
  /**
   * Can't be told now: dropped for now, but the editor must not move its log
   * position past it, so a save never trims it away; it is checked again.
   */
  | 'unverified'

/** A sender whose frames are dropped. */
export interface SenderRefusal {
  account: string
  /** What to call the sender (its address), or the account itself. */
  name: string
  /** `reset`: the account was reset; `unverified`: some frames couldn't be checked or didn't check out. */
  reason: 'reset' | 'unverified'
  /** The person may trust the sender here; what was held is then replayed (`whenTrusted`). */
  trust?: () => Promise<void>
}

export interface SenderCallbacks {
  /** Told once per sender and reason. */
  onRefused?: (refusal: SenderRefusal) => void
  /** A delivered message that isn't a frame at all: told at most once a minute. */
  onMalformed?: () => void
}

/** Whether delivered frames are their senders': one per session, closed with it. */
export interface SenderVerifier {
  /** `live`: during editing; false for a frame replayed from the log. Never throws. */
  verify(delivered: Uint8Array, live: boolean): Promise<FrameVerdict>
  /** Calls `listener` when a refused sender is trusted again; returns the unsubscribe. */
  whenTrusted(listener: () => void): () => void
  close(): void
}

/** What the relay's refusing this tab's sender came to. */
export interface SenderReplacement {
  /** Another sender for this tab; null when none can be had now (keep the old one). */
  next(): Promise<CollabSender | null>
}

export interface CollabCrypto {
  /** This tab's sender. Throws what `isDeviceLimit` recognises when none can be added. */
  sender(): Promise<CollabSender>
  /** The account has as many senders as it may: no live editing until one is removed. */
  isDeviceLimit(error: unknown): boolean
  /**
   * The relay keeps refusing `sender`. Null while it still stands (or that
   * can't be told now); otherwise it is dropped, and `next` gives another.
   */
  refused(sender: CollabSender): Promise<SenderReplacement | null>
  /** The relay socket's address for `sender`, asked again before every connect. */
  socketUrl(sender: CollabSender): Promise<string>
  /** Seals `frame` as `sender`'s, as the socket sends it. */
  seal(sender: CollabSender, frame: OutgoingFrame): Promise<Uint8Array>
  /**
   * Opens a frame as the relay delivers it. `anyGeneration`: a frame from
   * before the file was re-keyed opens too (a log replayed into a note);
   * otherwise only frames under the current key.
   */
  open(delivered: Uint8Array, opts: { anyGeneration: boolean }): Promise<OpenedFrame>
  /** A sender check for one session; it tells `callbacks` about refused senders. */
  senders(callbacks: SenderCallbacks): SenderVerifier
  /**
   * The Yjs client id of the file's first content (`deterministicSeed`), from
   * that content's update made under client id 0: the same on every peer for
   * the same content, different for different content. Below 2^53.
   */
  seedClientId(content: Uint8Array): Promise<number>
}
