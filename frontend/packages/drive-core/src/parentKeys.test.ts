import { describe, expect, it, vi } from 'vitest'
import type { Folder } from './model'

const put = vi.hoisted(() => vi.fn((_url: string, body: { keys: unknown[] }) => Promise.resolve({ data: { stored: body.keys.length } })))
vi.mock('@kutup/session/client', () => ({ default: { put } }))
vi.mock('./identity', () => ({ useDriveIdentity: vi.fn() }))
const access = vi.hoisted(() => ({ loadAccess: vi.fn(() => Promise.resolve({})), rotateFolder: vi.fn((f: { id: string }) => (f.id === 'raced' ? Promise.reject(new Error('409')) : Promise.resolve())) }))
vi.mock('./access', () => access)
vi.mock('./folders', () => ({ foldersKey: ['folders'], useFolders: vi.fn() }))
vi.mock('@kutup/crypto/folderTree', () => ({
  sealFolderKeyForParentV1: (_key: Uint8Array, _parent: Uint8Array, c: { folderId: string; parentFolderId: string; folderEpoch: number; parentEpoch: number }) =>
    Promise.resolve(`${c.folderId}@${c.folderEpoch}<${c.parentFolderId}@${c.parentEpoch}`),
}))
import { dueParentKeys, dueRekeys, rekeyFolders, writeParentKeys } from './parentKeys'

const key = new Uint8Array(32)
const folder = (id: string, over: Partial<Folder> = {}) =>
  ({ id, source: 'owned', name: id, parentId: null, key, keyEpoch: 1, parentKeyEpoch: null, ...over }) as Folder
const indexOf = (...all: Folder[]) => ({ all, byId: new Map(all.map((f) => [f.id, f])) })

describe("folder keys under their parents' keys", () => {
  it('are due when missing or under an older key of the parent', () => {
    const top = folder('top', { keyEpoch: 2 })
    const due = dueParentKeys(
      indexOf(
        top,
        folder('missing', { parentId: 'top' }),
        folder('stale', { parentId: 'top', parentKeyEpoch: 1 }),
        folder('current', { parentId: 'top', parentKeyEpoch: 2 }),
      ),
    )
    expect(due.map((d) => d.folder.id)).toEqual(['missing', 'stale'])
  })

  it('are never written for what is not ours, not open, or at the top level', () => {
    const due = dueParentKeys(
      indexOf(
        folder('top'),
        folder('closed', { parentId: 'top', key: null }),
        folder('theirs', { source: 'shared' }),
        folder('in-theirs', { source: 'shared', parentId: 'theirs' }),
        folder('orphan', { parentId: 'gone' }),
      ),
    )
    expect(due).toEqual([])
  })

  it('wait while either folder needs a new key', () => {
    const top = folder('top', { rekeyDue: true })
    expect(dueParentKeys(indexOf(top, folder('a', { parentId: 'top' })))).toEqual([])
    expect(dueParentKeys(indexOf(folder('top'), folder('a', { parentId: 'top', rekeyDue: true })))).toEqual([])
  })

  it('re-key from the top down, one failure not stopping the rest', async () => {
    const due = dueRekeys(
      indexOf(
        folder('deep', { parentId: 'raced', rekeyDue: true }),
        folder('raced', { parentId: 'top', rekeyDue: true }),
        folder('top'),
      ),
    )
    expect(due.map((f) => f.id)).toEqual(['raced', 'deep'])
    expect(await rekeyFolders(due, {} as never)).toBe(1)
    expect(access.rotateFolder).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'deep' }), {}, {}, { members: [], publicLinks: [], federatedShares: [] })
  })

  it('go to the server in batches, each naming both epochs', async () => {
    const top = folder('top', { keyEpoch: 3 })
    const due = Array.from({ length: 501 }, (_, n) => ({ folder: folder(`f${n}`, { parentId: 'top', keyEpoch: 2 }), parent: top }))
    expect(await writeParentKeys(due)).toBe(501)
    expect(put.mock.calls.map(([, body]) => body.keys.length)).toEqual([500, 1])
    expect(put.mock.calls[0][1].keys[0]).toEqual({ id: 'f0', parentId: 'top', keyEpoch: 2, parentKeyEpoch: 3, envelope: 'f0@2<top@3' })
  })
})
