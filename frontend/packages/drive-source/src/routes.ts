import type { FolderView } from './source'

// The Drive screens' own routes (`DriveRoutes`), which any app holding the
// screens shares: a folder's page. Where a file opens is the source's
// (`DriveSource.fileAddress`).

/** What a folder goes by in a list: its share, for one shared by itself from another server. */
export function folderItemId(folder: Pick<FolderView, 'id' | 'remoteShareId' | 'fromAbove'>): string {
  return folder.fromAbove ? folder.id : (folder.remoteShareId ?? folder.id)
}

/** A folder's page in the Drive screens. */
export function folderPath(folder: Pick<FolderView, 'id' | 'source' | 'remoteShareId' | 'fromAbove' | 'isRoot'>): string {
  if (folder.isRoot) return '/'
  // A file shared by itself has no folder to go back to.
  if (folder.source === 'file') return '/shared'
  // One below it goes by its own id, as any folder.
  if (folder.source === 'remote' && folder.remoteShareId && !folder.fromAbove) return `/remote/${folder.remoteShareId}`
  return `/folders/${folder.id}`
}
