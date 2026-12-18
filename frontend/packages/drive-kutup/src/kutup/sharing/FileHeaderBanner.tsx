import type { FileView, FolderView } from '@kutup/drive-source/source'
import type { ClaimedKeys } from '@kutup/drive-core/identityPins'
import { useSharedFiles } from '@kutup/drive-core/fileShares'
import { folderOwnerClaim } from '@kutup/drive-core/identityStatus'
import type { Folder } from '@kutup/drive-core/model'
import { IdentityBanner, VerifyPersonButton } from '@kutup/drive-ui/IdentityWarning'

/**
 * Someone else's file, as the file page's header shows who shared it
 * (moved from the page, docs/plans/drive-source.md, 3d): Verify beside the
 * name (`title`), and below the header a warning for the sharer, and for the
 * owner when the owner is someone else, while who they are may not be who
 * the server says (docs/plans/drive-identity-pins.md).
 */
export function KutupFileHeaderBanner({ folder, file, place }: { folder: FolderView; file: FileView; place: 'title' | 'below' }) {
  // A file shared by itself: its share says who shared it. (The list is the
  // page's own query, already loaded: no request of its own.)
  const shared = useSharedFiles({ enabled: folder.source === 'file' })
  const sharedFile = folder.source === 'file' ? shared.data?.find((s) => s.file.id === file.id) : undefined
  const owned = folder as Folder
  const sharedBy: { sharer: string; owner: string; sharerClaim: ClaimedKeys; ownerClaim: ClaimedKeys } | null = sharedFile
    ? { sharer: sharedFile.sharerAccount, owner: sharedFile.ownerAccount, sharerClaim: sharedFile.sharerClaim, ownerClaim: sharedFile.ownerClaim }
    : folder.source !== 'owned' && folder.ownerAccount
      ? { sharer: folder.ownerAccount, owner: folder.ownerAccount, sharerClaim: folderOwnerClaim(owned), ownerClaim: folderOwnerClaim(owned) }
      : null
  if (!sharedBy) return null
  if (place === 'title') return <VerifyPersonButton account={sharedBy.sharer} claimed={sharedBy.sharerClaim} />
  return (
    <>
      <IdentityBanner account={sharedBy.sharer} claimed={sharedBy.sharerClaim} />
      {sharedBy.owner !== sharedBy.sharer ? <IdentityBanner account={sharedBy.owner} claimed={sharedBy.ownerClaim} /> : null}
    </>
  )
}
