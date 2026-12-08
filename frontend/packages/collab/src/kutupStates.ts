// Kutup's saved states (docs/plans/drive-source.md, "3d"): a note's or place
// list's Yjs state, sealed as a revision of its own under the file's key and
// signed by this account (docs/plans/drive-block-format.md §2), stored as a
// version with the file's next metadata naming it (`commitState`). Moved
// unchanged from `session.ts` (loading, restoring, claiming the seed) and
// `snapshot.ts` (sealing and storing).

import { manifestSignerOf, newRevisionId, openDriveObject, sealDriveFile } from '@kutup/crypto/driveBlocks'
import api from '@kutup/session/client'
import { QuotaExceededError } from '@kutup/session/errors'
import { getSession } from '@kutup/session/store'
import { claimSeed, createVersion, listVersions, localBase, newestYjsVersion, patchVersion, type VersionRow } from './api'
import type { CollabStates } from './states'

/** The file's next metadata, sealed, naming a state (drive-core `stateCommitter`). */
export type StateCommit = <T>(
  revisionId: string,
  store: (metadata: { metadataEnvelope: string; metadataRevision: number }) => Promise<T>,
) => Promise<T>

export interface KutupStatesOptions {
  fileId: string
  /**
   * Where the file's calls go: here by default; for a file on another
   * server, its route through this server (docs/plans/collab-federation.md).
   */
  base?: string
  /** The file's current key and its generation: new states are sealed under it. */
  fileKey: Uint8Array
  keyGeneration: number
  /** Older generations' keys, for states stored before a re-key. */
  fileKeyAt?: (generation: number) => Promise<Uint8Array>
  /**
   * How a saved state commits with the file's next metadata naming it
   * (drive-core `stateCommitter`). Every block-format state needs it to
   * save (the server refuses one without); readers can go without.
   */
  commitState?: StateCommit
}

/** A file's saved states, as Kutup stores them. */
export function kutupStates(options: KutupStatesOptions): CollabStates {
  const { fileId, fileKey, keyGeneration, fileKeyAt, commitState } = options
  const base = options.base ?? localBase(fileId)

  const keyOf = async (generation: number): Promise<Uint8Array> => {
    if (generation === keyGeneration) return fileKey
    if (!fileKeyAt) throw new Error('no key for an older generation')
    return fileKeyAt(generation)
  }

  /** A version's stored blob, opened against its own sealed record (empty: it holds nothing). */
  const open = async (version: VersionRow): Promise<Uint8Array> => {
    const r = await api.get(`${base}/versions/${version.id}/download`, { responseType: 'arraybuffer' })
    const blob = new Uint8Array(r.data as ArrayBuffer)
    if (blob.length === 0) return blob
    // The digest and size whoever saved it committed to, under its revision id.
    return openDriveObject(blob, await keyOf(version.keyGeneration), {
      fileId,
      generation: version.keyGeneration,
      revisionId: version.id,
      revisionContentEnvelope: version.revisionContentEnvelope,
    })
  }

  return {
    async loadState() {
      // Only Yjs state: a whole-file version (never offered for these
      // files, but stored all the same) is left alone.
      const latest = newestYjsVersion(await listVersions(fileId, base))
      if (!latest) return null
      return { state: await open(latest), seq: latest.seqAtSnapshot }
    },

    async loadStateAt(versionId) {
      const version = (await listVersions(fileId, base)).find((v) => v.id === versionId)
      if (!version) throw new Error('no such version')
      const state = await open(version)
      if (state.length === 0) throw new Error('the version holds nothing')
      return state
    },

    async saveState(state, { label, keepForever = false, position }) {
      // A state is a revision of its own, signed by this account; its id
      // becomes the version's.
      const session = getSession()
      if (!session) throw new Error('not signed in')
      const revisionId = newRevisionId()
      const sealed = await sealDriveFile(
        state,
        fileKey,
        { fileId, revisionId, generation: keyGeneration },
        await manifestSignerOf(session.roots.identityRoot, session.accountId),
      )
      // One request: the server stores it, charges its measured size,
      // records the row and trims the log to `position.seq`. A 413 comes
      // back as QuotaExceededError.
      const store = (metadata?: { metadataEnvelope: string; metadataRevision: number }) =>
        createVersion(
          fileId,
          sealed.bytes,
          {
            kind: 'yjs',
            seqAtSnapshot: position.seq,
            docKeyId: position.docKeyId,
            label: label ?? null,
            keepForever,
            revisionId,
            revisionContentEnvelope: sealed.revisionContentEnvelope,
            metadata,
          },
          base,
        )
      // With the file's next metadata naming this state as the saved one.
      const recorded = commitState ? await commitState(revisionId, store) : await store()
      return { id: recorded.id, seqAtSnapshot: recorded.seqAtSnapshot }
    },

    async newestVersionId() {
      return (await listVersions(fileId, base))[0]?.id ?? null
    },

    async labelVersion(versionId, patch) {
      await patchVersion(fileId, versionId, patch, base)
    },

    async claimSeed() {
      return (await claimSeed(fileId, base)).committed
    },

    isQuotaExceeded: (error) => error instanceof QuotaExceededError,
  }
}
