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

/** The folder list is read again after every change here; another server is not asked each time. */
const ASK_EVERY_MS = 30_000

/** `refreshRemoteBelow`, unless it was just asked. */
export async function askRemoteBelow(shareId: string): Promise<boolean> {
  return Date.now() - (asked.get(shareId) ?? -Infinity) < ASK_EVERY_MS ? false : refreshRemoteBelow(shareId)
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
      .finally(() => asking.delete(shareId))
    asking.set(shareId, pending)
  }
  return pending
}

/**
 * The folders of `remote` (each shared by itself from another server) with
 * those known below them. An id that is already someone else's place, here
 * or in another share, is not taken: another server chooses its ids.
 */
export async function withRemoteBelow(remote: Folder[], taken: Iterable<string>): Promise<Folder[]> {
  const ids = new Set(taken)
  const direct = new Map(remote.map((f) => [f.id, f]))
  const below: Folder[] = []
  for (const top of remote) {
    const rows = known.get(top.remoteShareId!) ?? []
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
  return [...below, ...remote]
}
