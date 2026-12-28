import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { sealFolderKeyForParentV1 } from '@kutup/crypto/folderTree'
import api from '@kutup/session/client'
import { loadAccess, rotateFolder } from './access'
import { foldersKey, useFolders, type FolderIndex } from './folders'
import { useDriveIdentity, type DriveIdentity } from './identity'
import type { Folder } from './model'

/** As many as the server takes in one request. */
const BATCH = 500

/**
 * The owned subfolders whose key is not sealed under their parent's newest
 * key: just made (here, by the CLI, by another app), moved, or re-keyed, or
 * from before these copies existed.
 */
export function dueParentKeys(index: Pick<FolderIndex, 'all' | 'byId'>): { folder: Folder; parent: Folder }[] {
  return index.all.flatMap((folder) => {
    const parent = folder.parentId ? index.byId.get(folder.parentId) : undefined
    // A new key first; the copies follow it.
    if (folder.rekeyDue || parent?.rekeyDue) return []
    if (folder.source !== 'owned' || parent?.source !== 'owned' || !folder.key || !parent.key) return []
    return folder.parentKeyEpoch === parent.keyEpoch ? [] : [{ folder, parent }]
  })
}

/** Writes them; the server skips one whose folder moved or was re-keyed meanwhile (the next listing shows it again). */
export async function writeParentKeys(due: { folder: Folder; parent: Folder }[]): Promise<number> {
  let stored = 0
  for (let at = 0; at < due.length; at += BATCH) {
    const keys = await Promise.all(
      due.slice(at, at + BATCH).map(async ({ folder, parent }) => ({
        id: folder.id,
        parentId: parent.id,
        keyEpoch: folder.keyEpoch,
        parentKeyEpoch: parent.keyEpoch,
        envelope: await sealFolderKeyForParentV1(folder.key!, parent.key!, {
          folderId: folder.id,
          parentFolderId: parent.id,
          folderEpoch: folder.keyEpoch,
          parentEpoch: parent.keyEpoch,
        }),
      })),
    )
    stored += (await api.put<{ stored: number }>('/drive/collections/parent-keys', { keys })).data.stored
  }
  return stored
}

/** The owned folders waiting for a new key, those above before those below. */
export function dueRekeys(index: Pick<FolderIndex, 'all' | 'byId'>): Folder[] {
  const depth = (folder: Folder) => {
    const above = new Set<string>()
    for (let at = folder.parentId; at && !above.has(at); at = index.byId.get(at)?.parentId ?? null) above.add(at)
    return above.size
  }
  return index.all
    .filter((f) => f.source === 'owned' && f.rekeyDue && f.key && f.name)
    .map((folder) => ({ folder, depth: depth(folder) }))
    .sort((a, b) => a.depth - b.depth)
    .map(({ folder }) => folder)
}

/**
 * Gives each its new key, keeping everyone who has access to it. One that
 * fails (another tab was first, the connection went) waits for the next
 * listing; the server keeps it closed to new content until then.
 */
export async function rekeyFolders(due: Folder[], me: DriveIdentity): Promise<number> {
  let done = 0
  for (const folder of due) {
    const kept = await loadAccess(folder.id)
      .then((access) => rotateFolder(folder, me, access, { members: [], publicLinks: [], federatedShares: [] }))
      .then(() => true, () => false)
    if (kept) done += 1
  }
  return done
}

/**
 * Keeps every owned subfolder's key sealed under its parent's, so a link to
 * a folder reaches what is below it whoever made it and wherever
 * (docs/plans/drive-shared-subfolders.md), and gives the folders someone lost
 * access to from above their new keys. Runs when the folder list changes, so
 * what a closed tab left undone goes on at the next visit.
 */
export function useKeepParentKeys() {
  const folders = useFolders()
  const identity = useDriveIdentity()
  const queryClient = useQueryClient()
  const busy = useRef(false)
  useEffect(() => {
    const me = identity.data
    if (!folders.data || !me || busy.current) return
    const rekeys = dueRekeys(folders.data)
    const due = dueParentKeys(folders.data)
    if (rekeys.length === 0 && due.length === 0) return
    busy.current = true
    // Another tab or device may write them too: the same copies. A failure
    // waits for the next listing.
    void (async () => {
      const changed = (await rekeyFolders(rekeys, me)) + (await writeParentKeys(due))
      busy.current = false
      if (changed > 0) await queryClient.invalidateQueries({ queryKey: foldersKey })
    })().catch(() => {
      busy.current = false
    })
  }, [folders.data, identity.data, queryClient])
}
