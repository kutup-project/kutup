import { openFolderBelowV1, type FolderBelowWireV1 } from '@kutup/crypto/folderTree'
import type { CollectionRowWithTimes } from './folders'
import { folderKeyAt } from './keyring'
import type { Folder } from './model'

/**
 * The folders this account reaches through a shared one above them
 * (docs/plans/drive-shared-subfolders.md), each opened from its parent's key
 * and checked against the owner's signed statement. One that does not open is
 * left out, and so is what is below it: its key can't be reached.
 */
export async function openFoldersBelow(rows: CollectionRowWithTimes[], shared: Folder[]): Promise<Folder[]> {
  const children = new Map<string, CollectionRowWithTimes[]>()
  const itself = new Set(shared.map((f) => f.id))
  for (const row of rows) {
    if (itself.has(row.id) || !row.parentCollectionId || !row.parentKeyEnvelope || !row.parentKeyEpoch) continue
    children.set(row.parentCollectionId, [...(children.get(row.parentCollectionId) ?? []), row])
  }
  const out: Folder[] = []
  let level = shared.filter((f) => f.key)
  while (level.length > 0) {
    const found = await Promise.all(
      level.flatMap((parent) => {
        const below = children.get(parent.id) ?? []
        // Each folder once, whatever the list says: a loop ends here.
        children.delete(parent.id)
        return below.map((row) => openOne(row, parent).catch(() => null))
      }),
    )
    level = found.filter((f) => f !== null)
    out.push(...level)
  }
  return out
}

/** As for shares: opened once per exact envelopes; a failure is tried again. */
const opened = new Map<string, Promise<{ key: Uint8Array; name: string }>>()

async function openOne(row: CollectionRowWithTimes, parent: Folder): Promise<Folder> {
  // A folder is its parent's owner's: another's statement is not for this tree.
  if (row.ownerAccountId !== parent.ownerAccountId) throw new Error('the folder is not its parent\'s owner\'s')
  const cacheKey = `${parent.epochStatementHash}:${row.epochStatementHash}:${row.parentKeyEnvelope}:${row.nameEnvelope}`
  let pending = opened.get(cacheKey)
  if (!pending) {
    const wire: FolderBelowWireV1 = {
      id: row.id,
      parentId: parent.id,
      nameEnvelope: row.nameEnvelope,
      nameRevision: row.nameRevision,
      keyEpoch: row.keyEpoch,
      epochStatement: row.epochStatement,
      epochStatementHash: row.epochStatementHash,
      parentKeyEnvelope: row.parentKeyEnvelope!,
      parentKeyEpoch: row.parentKeyEpoch!,
    }
    pending = folderKeyAt(parent, wire.parentKeyEpoch).then((parentKey) =>
      openFolderBelowV1(wire, parentKey, { accountId: parent.ownerAccountId, authorityPublicKey: parent.ownerAuthorityPublicKey }),
    )
    pending.catch(() => opened.delete(cacheKey))
    opened.set(cacheKey, pending)
  }
  const { key, name } = await pending
  return {
    source: parent.source,
    ...(parent.remoteShareId ? { remoteShareId: parent.remoteShareId } : {}),
    id: row.id,
    parentId: parent.id,
    name,
    key,
    keyEpoch: row.keyEpoch,
    ownerAccountId: parent.ownerAccountId,
    ownerAuthorityPublicKey: parent.ownerAuthorityPublicKey,
    epochStatementHash: row.epochStatementHash,
    nameRevision: row.nameRevision,
    color: row.color ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ownerAccount: parent.ownerAccount,
    ownerSigningPublicKey: parent.ownerSigningPublicKey,
    ownerIncarnationId: parent.ownerIncarnationId,
    canUpload: row.canUpload === true,
    canDelete: row.canDelete === true,
    canManage: false,
    isRoot: false,
    nameHash: row.nameHash ?? null,
    fromAbove: true,
  }
}
