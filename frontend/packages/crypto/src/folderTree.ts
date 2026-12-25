import { DRIVE_ENVELOPE_PURPOSE, openDriveEnvelope, sealDriveEnvelope, type DriveEnvelopeContextV1 } from './driveEnvelope'

/**
 * A folder's key sealed under its parent folder's key
 * (docs/plans/drive-shared-subfolders.md): whoever holds a folder's key, by a
 * share or a link, walks down to every folder below it. The key that comes
 * out is still checked against its folder's signed history
 * (collectionKeyring.ts), so a server can't hand back a substitute.
 */
export interface ParentKeyContextV1 {
  folderId: string
  parentFolderId: string
  /** The folder's key epoch: which of its keys this is. */
  folderEpoch: number
  /** The parent's key epoch: which of its keys opens it. */
  parentEpoch: number
}

function contextOf(c: ParentKeyContextV1): DriveEnvelopeContextV1 {
  if (c.folderId === c.parentFolderId) throw new Error('a folder is not its own parent')
  return {
    purpose: DRIVE_ENVELOPE_PURPOSE.parentCollectionKey,
    epoch: c.folderEpoch,
    revision: BigInt(c.parentEpoch),
    objectId: c.folderId,
    parentId: c.parentFolderId,
  }
}

export async function sealFolderKeyForParentV1(folderKey: Uint8Array, parentKey: Uint8Array, c: ParentKeyContextV1): Promise<string> {
  return sealDriveEnvelope(folderKey, parentKey, contextOf(c))
}

export async function openFolderKeyFromParentV1(envelope: string, parentKey: Uint8Array, c: ParentKeyContextV1): Promise<Uint8Array> {
  return openDriveEnvelope(envelope, parentKey, contextOf(c))
}
