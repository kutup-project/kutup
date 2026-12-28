import { beforeEach, describe, expect, it, vi } from 'vitest'

// Opening is checked by the crypto package (folderTree.test.ts).
vi.mock('@kutup/crypto/folderTree', () => ({
  openFolderBelowV1: (row: { id: string }) => Promise.resolve({ key: new Uint8Array([2]), name: row.id.toUpperCase() }),
}))
vi.mock('./keyring', () => ({ folderKeyAt: (folder: { key: Uint8Array }) => Promise.resolve(folder.key) }))
const get = vi.fn()
vi.mock('@kutup/session/client', () => ({ default: { get } }))

const { askRemoteBelow, refreshRemoteBelow, withRemoteBelow } = await import('./remoteBelow')
const { folderLocation } = await import('./model')

const share = (id: string, remoteShareId: string) =>
  ({
    source: 'remote', id, remoteShareId, parentId: null, key: new Uint8Array([1]), keyEpoch: 1, ownerAccountId: 'ada',
    ownerAuthorityPublicKey: 'pk', epochStatementHash: `h-${id}`, ownerAccount: 'ada@far.example', canUpload: true, canDelete: false,
  }) as never
const row = (id: string, parentId: string) => ({
  id, parentId, nameEnvelope: 'n', nameRevision: 1, keyEpoch: 1, epochStatement: 's', epochStatementHash: `h-${id}`,
  parentKeyEnvelope: 'e', parentKeyEpoch: 1, createdAt: 'c',
})
const lists = (rows: object[]) => get.mockResolvedValueOnce({ data: rows })

describe('the folders below one shared from another server', () => {
  beforeEach(() => get.mockReset())

  it('show once their server answered, reached through the share', async () => {
    const top = share('top', 's1')
    expect(await withRemoteBelow([top], [])).toEqual([top])
    lists([row('sub', 'top'), row('deep', 'sub')])
    expect(await refreshRemoteBelow('s1')).toBe(true)
    const [sub, deep, last] = await withRemoteBelow([top], [])
    expect(last).toBe(top)
    expect(sub).toMatchObject({ source: 'remote', remoteShareId: 's1', fromAbove: true, parentId: 'top', name: 'SUB', canUpload: true, canManage: false })
    expect(folderLocation(sub)).toEqual({ kind: 'remote', shareId: 's1', below: { folder: 'sub' } })
    expect(deep.parentId).toBe('sub')
    // The same list again changes nothing; just asked, it isn't asked again.
    lists([row('sub', 'top'), row('deep', 'sub')])
    expect(await refreshRemoteBelow('s1')).toBe(false)
    expect(await askRemoteBelow('s1')).toBe(false)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('stay as known while the server is out of reach, and go when it says so', async () => {
    const top = share('top2', 's2')
    lists([row('sub2', 'top2')])
    await refreshRemoteBelow('s2')
    get.mockRejectedValueOnce(new Error('network'))
    expect(await refreshRemoteBelow('s2')).toBe(false)
    expect(await withRemoteBelow([top], [])).toHaveLength(2)
    get.mockRejectedValueOnce({ isAxiosError: true, response: { status: 404 } })
    expect(await refreshRemoteBelow('s2')).toBe(true)
    expect(await withRemoteBelow([top], [])).toHaveLength(1)
  })

  it('never take the place of a folder here, and one shared by itself keeps its share', async () => {
    const top = share('top3', 's3')
    const itself = share('both', 's4')
    lists([row('mine', 'top3'), row('both', 'top3')])
    await refreshRemoteBelow('s3')
    const found = await withRemoteBelow([top, itself], ['mine'])
    expect(found.map((f) => f.id)).toEqual(['top3', 'both'])
    expect(found[1]).toMatchObject({ remoteShareId: 's4', parentId: 'top3' })
    expect(found[1].fromAbove).toBeUndefined()
  })
})
