import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { sealFolderKeyForParentV1 } from '@kutup/crypto/folderTree'
import api from '@kutup/session/client'
import { foldersKey, useFolders, type FolderIndex } from './folders'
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

/**
 * Keeps every owned subfolder's key sealed under its parent's, so a link to
 * a folder reaches what is below it whoever made it and wherever
 * (docs/plans/drive-shared-subfolders.md). Runs when the folder list changes.
 */
export function useKeepParentKeys() {
  const folders = useFolders()
  const queryClient = useQueryClient()
  useEffect(() => {
    const due = folders.data ? dueParentKeys(folders.data) : []
    if (due.length === 0) return
    // Another tab or device may write them too: the same copies. A failure
    // waits for the next listing.
    void writeParentKeys(due).then(
      (stored) => (stored > 0 ? queryClient.invalidateQueries({ queryKey: foldersKey }) : undefined),
      () => undefined,
    )
  }, [folders.data, queryClient])
}
