import { verifyCollectionEpochStatement } from './collectionEpoch'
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

/** A folder below a shared one, as the server lists it. */
export interface FolderBelowWireV1 {
  id: string
  parentId: string
  nameEnvelope: string
  nameRevision: number
  keyEpoch: number
  epochStatement: string
  epochStatementHash: string
  parentKeyEnvelope: string
  parentKeyEpoch: number
}

/**
 * Opens a folder from its parent's key (of `row.parentKeyEpoch`), checked
 * against the owner's signed statement of the folder's key: a copy the
 * server made up, or kept from another folder, does not open.
 */
export async function openFolderBelowV1(
  row: FolderBelowWireV1,
  parentKey: Uint8Array,
  owner: { accountId: string; authorityPublicKey: string },
): Promise<{ key: Uint8Array; name: string }> {
  const key = await openFolderKeyFromParentV1(row.parentKeyEnvelope, parentKey, {
    folderId: row.id,
    parentFolderId: row.parentId,
    folderEpoch: row.keyEpoch,
    parentEpoch: row.parentKeyEpoch,
  })
  const hash = await verifyCollectionEpochStatement(row.epochStatement, owner.authorityPublicKey, key, row.id, owner.accountId, row.keyEpoch)
  if (hash !== row.epochStatementHash) throw new Error('collection epoch statement hash mismatch')
  const name = await openDriveEnvelope(row.nameEnvelope, key, {
    purpose: DRIVE_ENVELOPE_PURPOSE.collectionName,
    epoch: row.keyEpoch,
    revision: BigInt(row.nameRevision),
    objectId: row.id,
    parentId: owner.accountId,
  })
  return { key, name: new TextDecoder().decode(name) }
}
