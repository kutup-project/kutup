import { describe, expect, it, vi } from 'vitest'

// Opening is checked by the crypto package (folderTree.test.ts); here, the walk.
vi.mock('@kutup/crypto/folderTree', () => ({
  openFolderBelowV1: (row: { id: string; parentKeyEnvelope: string }, parentKey: Uint8Array, owner: { accountId: string }) =>
    row.parentKeyEnvelope === `under ${parentKey[0]}` && owner.accountId === 'ada'
      ? Promise.resolve({ key: new Uint8Array([parentKey[0] + 1]), name: row.id.toUpperCase() })
      : Promise.reject(new Error('does not open')),
}))
vi.mock('./keyring', () => ({
  folderKeyAt: (folder: { key: Uint8Array; keyEpoch: number }, epoch: number) =>
    epoch === folder.keyEpoch ? Promise.resolve(folder.key) : Promise.resolve(new Uint8Array([90])),
}))

const { openFoldersBelow } = await import('./foldersBelow')

const top = {
  source: 'shared', id: 'top', parentId: 'hidden', key: new Uint8Array([1]), keyEpoch: 2, ownerAccountId: 'ada',
  ownerAuthorityPublicKey: 'pk', epochStatementHash: 'h', ownerAccount: 'ada@kutup.dev',
} as never
const row = (id: string, parentCollectionId: string, parentKeyEnvelope: string, more: object = {}) =>
  ({
    id, parentCollectionId, parentKeyEnvelope, parentKeyEpoch: 2, ownerAccountId: 'ada', keyEpoch: 2, nameEnvelope: 'n', nameRevision: 1,
    epochStatement: 's', epochStatementHash: `h-${id}`, canUpload: true, canDelete: false, createdAt: 'c', updatedAt: 'u', ...more,
  }) as never

describe('the folders below a shared one', () => {
  it('open from the shared one down, in any order, with the rights the server gives', async () => {
    const found = await openFoldersBelow([row('deep', 'mid', 'under 2'), row('mid', 'top', 'under 1')], [top])
    expect(found.map((f) => [f.id, f.parentId, f.name])).toEqual([['mid', 'top', 'MID'], ['deep', 'mid', 'DEEP']])
    expect(found[1]).toMatchObject({ source: 'shared', fromAbove: true, canUpload: true, canDelete: false, canManage: false, ownerAccount: 'ada@kutup.dev' })
  })

  it('open from an older key of the parent', async () => {
    const [found] = await openFoldersBelow([row('old', 'top', 'under 90', { parentKeyEpoch: 1 })], [top])
    expect(found?.name).toBe('OLD')
  })

  it('leave out one that does not open, what is below it, another owner\'s, and end on a loop', async () => {
    const rows = [
      row('forged', 'top', 'under 7'),
      row('below-forged', 'forged', 'under 8'),
      row('theirs', 'top', 'under 1', { ownerAccountId: 'eve' }),
      row('good', 'top', 'under 1'),
      row('top', 'good', 'under 2'),
    ]
    const found = await openFoldersBelow(rows, [top])
    expect(found.map((f) => f.id)).toEqual(['good'])
  })
})
