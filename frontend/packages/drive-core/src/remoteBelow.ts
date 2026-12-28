import { isAxiosError } from 'axios'
import type { FolderBelowWireV1 } from '@kutup/crypto/folderTree'
import api from '@kutup/session/client'
import type { CollectionRowWithTimes } from './folders'
import { openFoldersBelow } from './foldersBelow'
import type { Folder } from './model'

/**
 * The folders below those shared from other servers
 * (docs/plans/drive-shared-subfolders.md, slice 4). Each share's list comes
 * from its owner's server, which may be slow or away, so Drive never waits
 * for it: the folder list is drawn with what is known, the lists are asked
 * for beside it, and one that changed draws the folders again.
 */
type Row = FolderBelowWireV1 & { createdAt: string }

const known = new Map<string, Row[]>()
const asking = new Map<string, Promise<boolean>>()
const asked = new Map<string, number>()
/** The shares whose server answered, or failed to, at least once. */
const answered = new Set<string>()
/** Moves on when a folder list drawn before would now differ. */
let version = 0

/** The folder list is read again after every change here; another server is not asked each time. */
const ASK_EVERY_MS = 30_000

/** `refreshRemoteBelow`, or the answer still on its way, unless it was just asked. */
export async function askRemoteBelow(shareId: string): Promise<boolean> {
  const pending = asking.get(shareId)
  if (pending) return pending
  return Date.now() - (asked.get(shareId) ?? -Infinity) < ASK_EVERY_MS ? false : refreshRemoteBelow(shareId)
}

/**
 * Calls `onChange` when an answer makes a folder list drawn at `drawn`
 * (`withRemoteBelow`) out of date, those that came while it was drawn
 * included. Call it once that list is in use.
 */
export function followRemoteBelow(shareIds: string[], drawn: number, onChange: () => void): void {
  let seen = drawn
  for (const shareId of shareIds) {
    void askRemoteBelow(shareId).then(() => {
      if (version === seen) return
      seen = version
      onChange()
    })
  }
}

/** Asks one share's server for the folders below it; whether they changed. */
export function refreshRemoteBelow(shareId: string): Promise<boolean> {
  let pending = asking.get(shareId)
  if (!pending) {
    asked.set(shareId, Date.now())
    pending = api
      .get<Row[]>(`/drive/federation/folder-shares/${shareId}/folders`)
      .then(({ data }) => data)
      .catch((error: unknown): Row[] | null =>
        // Gone, or a server from before these lists: none. Out of reach: as before.
        isAxiosError(error) && error.response?.status === 404 ? [] : null,
      )
      .then((rows) => {
        if (!rows || JSON.stringify(rows) === JSON.stringify(known.get(shareId) ?? [])) return false
        known.set(shareId, rows)
        return true
      })
      .then((changed) => {
        asking.delete(shareId)
        const first = !answered.has(shareId)
        answered.add(shareId)
        // The last first answer too: until it, a folder may still turn up.
        if (changed || (first && asking.size === 0)) version += 1
        return changed
      })
    asking.set(shareId, pending)
  }
  return pending
}

/**
 * The folders of `remote` (each shared by itself from another server) with
 * those known below them. An id that is already someone else's place, here
 * or in another share, is not taken: another server chooses its ids.
 * `pending`: a server has not answered yet, so more may turn up.
 */
export async function withRemoteBelow(
  remote: Folder[],
  taken: Iterable<string>,
): Promise<{ folders: Folder[]; pending: boolean; drawn: number }> {
  // All of it as it is now: an answer that comes while folders open is `followRemoteBelow`'s.
  const drawn = version
  const pending = remote.some((f) => !answered.has(f.remoteShareId!))
  const lists = remote.map((top) => ({ top, rows: known.get(top.remoteShareId!) ?? [] }))
  const ids = new Set(taken)
  const direct = new Map(remote.map((f) => [f.id, f]))
  const below: Folder[] = []
  for (const { top, rows } of lists) {
    const found = await openFoldersBelow(
      rows.map(
        (row): CollectionRowWithTimes =>
          ({
            ...row,
            parentCollectionId: row.parentId,
            ownerAccountId: top.ownerAccountId,
            canUpload: top.canUpload,
            canDelete: top.canDelete,
            updatedAt: row.createdAt,
          }) as unknown as CollectionRowWithTimes,
      ),
      [top],
    )
    for (const folder of found) {
      const itself = direct.get(folder.id)
      if (itself && itself.ownerAccountId === top.ownerAccountId && itself.ownerAccount === top.ownerAccount) {
        // Shared by itself too: it stays that, and shows in its place as well.
        itself.parentId = folder.parentId
      } else if (!itself && !ids.has(folder.id)) {
        ids.add(folder.id)
        below.push(folder)
      }
    }
  }
  return { folders: [...below, ...remote], pending, drawn }
}
