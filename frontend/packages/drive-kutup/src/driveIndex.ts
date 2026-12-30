import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { allFilesKey, folderFilesKey, loadAllFiles, loadFolderFiles } from '@kutup/drive-core/files'
import { useFolders } from '@kutup/drive-core/folders'
import { useDriveIdentity } from '@kutup/drive-core/identity'
import type { DriveFile, Folder } from '@kutup/drive-core/model'

export interface IndexedFile {
  folder: Folder
  file: DriveFile
}

/**
 * Every folder and file the account can see, decrypted, for search. The
 * server cannot search names it cannot read, so the browser lists all files
 * (one request, as Office's home) and searches in memory. A folder that list
 * does not have (one on another server, or shared since) is listed by
 * itself, by the folder pages' cached query. Off until search is used, so
 * browsing never pays for it.
 */
export function useDriveIndex(enabled: boolean) {
  const folders = useFolders()
  const identity = useDriveIdentity()
  const queryClient = useQueryClient()
  const all = folders.data?.all
  const listing = useQuery({
    queryKey: [...allFilesKey, identity.data?.accountId],
    enabled: enabled && Boolean(all),
    queryFn: () => loadAllFiles(all!, queryClient),
  })
  const listed = listing.data
  const others = useMemo(() => {
    if (!enabled) return []
    const readable = (all ?? []).filter((f) => f.key)
    // Those on other servers at once; any other missing only once the list is here.
    return readable.filter((f) => (listed ? !listed.has(f.id) : f.source === 'remote'))
  }, [enabled, all, listed])
  const lists = useQueries({
    queries: others.map((folder) => ({
      queryKey: folderFilesKey(folder),
      queryFn: () => loadFolderFiles(folder),
    })),
    combine: (results) => ({ data: results.map((r) => r.data), pending: results.some((r) => r.isPending) }),
  })
  const files = useMemo(() => {
    const found: IndexedFile[] = []
    if (!enabled) return found
    const add = (folder: Folder, inside: DriveFile[] | undefined) => {
      for (const file of inside ?? []) if (file.name) found.push({ folder, file })
    }
    for (const folder of all ?? []) if (folder.key) add(folder, listed?.get(folder.id))
    others.forEach((folder, i) => add(folder, lists.data[i]))
    return found
  }, [enabled, all, listed, others, lists.data])
  return {
    index: folders.data,
    files,
    loading: folders.isPending || (enabled && listing.isPending) || lists.pending,
    failed: listing.isError,
  }
}
