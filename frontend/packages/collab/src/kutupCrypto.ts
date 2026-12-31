// Kutup's collaboration crypto (docs/plans/drive-source.md, "3e"): frames
// sealed under the file's key and signed by this sign-in's device, listed in
// the account's manifest (docs/plans/one-device-list.md §8); senders checked
// against theirs. Today's calls from the editors and `openCollabSession`,
// moved unchanged.

import {
  currentDevice,
  deviceRefused,
  stillListed,
  TooManyDevicesError,
  type CurrentDevice,
} from '@kutup/session/currentDevice'
import { yjsSeedClientId } from '@kutup/crypto/yjsSeed'
import { localBase } from './api'
import type { CollabCrypto, CollabSender } from './crypto'
import { encryptCollabFrame, openCollabFrame, openCollabFrameAtGeneration } from './cryptoFrame'
import { SenderCheck, type AuthorityVerdict } from './senders'
import { collabSocketUrl } from './socketUrl'

export interface KutupCryptoOptions {
  fileId: string
  /**
   * Where the relay socket goes: here by default; for a file on another
   * server, its route through this server (docs/plans/collab-federation.md).
   */
  base?: string
  /** The file's current key and its generation: frames are sealed under it. */
  fileKey: Uint8Array
  keyGeneration: number
  /** Older generations' keys, for frames sealed before a re-key. */
  fileKeyAt?: (generation: number) => Promise<Uint8Array>
  /** The identity pins' word on an account's authority (drive-core's `accountAuthorityVerdict`). */
  authority: AuthorityVerdict
  /** What to call an account (drive-core's `accountNameOfKey`). */
  name?: (account: string) => Promise<string | null>
}

/** The senders this module gave out: only those seal. */
const issued = new WeakSet<CollabSender>()

function issue(device: CurrentDevice): CurrentDevice {
  issued.add(device)
  return device
}

function deviceOf(sender: CollabSender): CurrentDevice {
  if (!issued.has(sender)) throw new Error('not a sender of this sign-in')
  return sender as CurrentDevice
}

/** A file's collaboration crypto, as Kutup does it. */
export function kutupCrypto(options: KutupCryptoOptions): CollabCrypto {
  const { fileId, fileKey, keyGeneration, fileKeyAt } = options
  const base = options.base ?? localBase(fileId)

  const keyOf = async (generation: number): Promise<Uint8Array> => {
    if (generation === keyGeneration) return fileKey
    if (!fileKeyAt) throw new Error('no key for an older generation')
    return fileKeyAt(generation)
  }

  return {
    async sender() {
      return issue(await currentDevice())
    },
    isDeviceLimit: (error) => error instanceof TooManyDevicesError,
    async refused(sender) {
      // Still listed, or that can't be told now: the socket was refused for another reason.
      if ((await stillListed(deviceOf(sender))) !== false) return null
      // Forgotten, so the next `currentDevice` registers another (once per page).
      const fresh = await deviceRefused()
      return { next: async () => (fresh ? issue(await currentDevice()) : null) }
    },
    async socketUrl(sender) {
      return collabSocketUrl(deviceOf(sender), base)
    },
    async seal(sender, frame) {
      return encryptCollabFrame(
        frame.plaintext,
        frame.kind,
        { fileId, keyGeneration, docKeyId: frame.docKeyId, sequence: frame.sequence },
        fileKey,
        deviceOf(sender),
      )
    },
    async open(delivered, { anyGeneration }) {
      // A frame from before a re-key opens with its generation's key.
      const opened = anyGeneration
        ? await openCollabFrameAtGeneration(delivered, keyOf, { fileId, keyGeneration })
        : await openCollabFrame(delivered, fileKey, { fileId, keyGeneration })
      const { sender, deviceId, kind, sequence, plaintext } = opened
      return { sender, deviceId, kind, sequence, plaintext }
    },
    senders: (callbacks) => new SenderCheck({ ...callbacks, authority: options.authority, name: options.name }),
    seedClientId: (content) => yjsSeedClientId(fileId, content),
  }
}
