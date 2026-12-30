// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../crypto/src/rustWasm', async () => {
  const [{ readFile }, module] = await Promise.all([
    import('node:fs/promises'),
    import('../../../../wasm/crypto-wasm/kutup_crypto_wasm.js'),
  ])
  const wasm = await readFile(new URL(
    '../../../../wasm/crypto-wasm/kutup_crypto_wasm_bg.wasm',
    import.meta.url,
  ))
  await module.default({ module_or_path: wasm })
  return { getCryptoWasm: () => Promise.resolve(module) }
})


const http = vi.hoisted(() => ({ get: vi.fn(), interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } }))
vi.mock('@kutup/session/client', () => ({ default: http }))
vi.mock('@kutup/drive-core/playback', () => ({ openPublicPlayback: vi.fn() }))
vi.mock('@kutup/session/store', () => ({ getAccessToken: () => null }))
const zip = vi.hoisted(() => ({ saved: [] as { path: string; content?: unknown }[], name: '' }))
vi.mock('@kutup/session/apiBase', () => ({ resolveApiBase: () => Promise.resolve('https://api') }))
vi.mock('@kutup/files/zipDownload', async (original) => ({
  ...(await original<object>()),
  saveZip: async (name: string, entries: () => Promise<typeof zip.saved>) => {
    zip.name = name
    zip.saved = await entries()
    return zip.saved.length ? 'done' : 'empty'
  },
}))
vi.mock('@kutup/session/apps', () => ({ goToLinkHome: () => Promise.resolve(false) }))

import { deriveAccountIdentityKeys, sealPublicLinkCollectionKeyV1 } from '@kutup/crypto'
import { asIdentityRoot } from '@kutup/crypto/accountRoots.testing'
import { createCollectionEpochStatement, verifyCollectionEpochStatement } from '@kutup/crypto/collectionEpoch'
import { sealPreviousCollectionKey } from '@kutup/crypto/collectionKeyring'
import { DRIVE_ENVELOPE_PURPOSE, sealDriveEnvelope } from '@kutup/crypto/driveEnvelope'
import { sealFolderKeyForParentV1 } from '@kutup/crypto/folderTree'
import { encodeLinkFragment } from '@kutup/crypto/linkFragment'
import { downloadPublicZip, loadShare, PublicLinkError, type PublicFile } from './share'

const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`
const OWNER = id(9)
const root = asIdentityRoot(btoa(String.fromCharCode(...new Uint8Array(32).fill(5))))
const secret = new Uint8Array(32).fill(7)
const keyOf = (n: number, epoch = 1) => new Uint8Array(32).fill(n * 16 + epoch)

async function below(n: number, name: string, parent: number, parentEpoch: number, over = {}) {
  const { authorityPublicKey } = await deriveAccountIdentityKeys(root)
  const epochStatement = await createCollectionEpochStatement(root, keyOf(n), id(n), OWNER, 1)
  return {
    id: id(n),
    parentId: id(parent),
    keyEpoch: 1,
    nameRevision: 1,
    nameEnvelope: await sealDriveEnvelope(new TextEncoder().encode(name), keyOf(n), {
      purpose: DRIVE_ENVELOPE_PURPOSE.collectionName, epoch: 1, revision: 1n, objectId: id(n), parentId: OWNER,
    }),
    epochStatement,
    epochStatementHash: await verifyCollectionEpochStatement(epochStatement, authorityPublicKey, keyOf(n), id(n), OWNER, 1),
    parentKeyEpoch: parentEpoch,
    parentKeyEnvelope: await sealFolderKeyForParentV1(keyOf(n), keyOf(parent, parentEpoch), {
      folderId: id(n), parentFolderId: id(parent), folderEpoch: 1, parentEpoch,
    }),
    createdAt: '2026-12-28T00:00:00Z',
    ...over,
  }
}

/** The shared folder (1) is at its second key; `folders` are what the server lists below it. */
async function serve(folders: unknown[], includeSubfolders = true) {
  const { authorityPublicKey } = await deriveAccountIdentityKeys(root)
  const first = await createCollectionEpochStatement(root, keyOf(1, 1), id(1), OWNER, 1)
  const firstHash = await verifyCollectionEpochStatement(first, authorityPublicKey, keyOf(1, 1), id(1), OWNER, 1)
  const second = await createCollectionEpochStatement(root, keyOf(1, 2), id(1), OWNER, 2, firstHash)
  const answers: Record<string, unknown> = {
    '': {
      id: id(8), keyRevision: 1, shareType: 'collection', targetId: id(1), ownerAccountId: OWNER, ownerAccount: 'a@example.org',
      ownerAuthorityPublicKey: authorityPublicKey, collectionKeyEpoch: 2, collectionKind: 'folder', includeSubfolders,
      collectionKeyEnvelope: await sealPublicLinkCollectionKeyV1(keyOf(1, 2), secret, { collectionId: id(1), ownerAccountId: OWNER, epoch: 2 }),
    },
    '/folders': folders,
    '/files': [],
    '/epochs': [
      { epoch: 1, epochStatement: first, epochStatementHash: firstHash },
      { epoch: 2, epochStatement: second, epochStatementHash: '', previousKeyEnvelope: await sealPreviousCollectionKey(keyOf(1, 1), keyOf(1, 2), id(1), OWNER, 2) },
    ],
  }
  http.get.mockReset()
  http.get.mockImplementation((url: string) => Promise.resolve({ data: answers[url.replace('/drive/public-links/tok', '')] }))
}

describe("a link's folders below the shared one", () => {
  beforeEach(() => vi.stubGlobal('window', { location: { hash: `#${encodeLinkFragment(secret).replace(/^#/, '')}` } }))

  it('open from the link key down, also under an older key of the parent', async () => {
    // 2 is still sealed under the shared folder's first key: reached through its history.
    await serve([await below(3, 'Deep', 2, 1), await below(2, 'Reports', 1, 1), await below(4, 'New', 1, 2)])
    const share = await loadShare('tok', undefined, id(3))
    expect(share.folders.map((f) => [f.name, f.parentId]).sort()).toEqual([['Deep', id(2)], ['New', null], ['Reports', null]])
    expect(share.folderId).toBe(id(3))
    expect(http.get).toHaveBeenLastCalledWith('/drive/public-links/tok/files', expect.objectContaining({ params: { folder: id(3) } }))
  })

  it('leave out one the server made up, and what is below it', async () => {
    const wrongKey = await below(2, 'Fake', 1, 2)
    const { parentKeyEnvelope } = await below(4, 'New', 1, 2)
    await serve([{ ...wrongKey, parentKeyEnvelope }, await below(3, 'Deep', 2, 1), await below(4, 'New', 1, 2)])
    expect((await loadShare('tok')).folders.map((f) => f.name)).toEqual(['New'])
  })

  it('are not asked for when the link covers one folder, and one of them is not found', async () => {
    await serve([await below(2, 'Reports', 1, 2)], false)
    expect((await loadShare('tok')).folders).toEqual([])
    expect(http.get.mock.calls.some(([url]) => String(url).endsWith('/folders'))).toBe(false)
    const refused = await loadShare('tok', undefined, id(2)).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(PublicLinkError)
    expect((refused as PublicLinkError).failure).toBe('notFound')
  })
})

describe('a ZIP of what a link shows', () => {
  beforeEach(() => vi.stubGlobal('window', { location: { hash: `#${encodeLinkFragment(secret).replace(/^#/, '')}` } }))
  const file = (name: string | null) => ({ row: { id: id(7) }, name, fileKey: name ? new Uint8Array(32) : null, content: name ? {} : null }) as unknown as PublicFile

  it('has each folder with all below it, empty ones too, and every name once', async () => {
    await serve([await below(3, 'Deep', 2, 1), await below(2, '../Reports', 1, 1), await below(4, 'New', 1, 2)])
    const items = { files: [file('a.txt'), file('A.txt'), file(null)], folders: [{ id: id(2) }] }
    await expect(downloadPublicZip('tok', items, 'Trip', vi.fn())).resolves.toEqual({ result: 'done', skipped: 1 })
    expect(zip.name).toBe('Trip')
    // Not the folder that was not chosen (New).
    expect(zip.saved.map((e) => [e.path, Boolean(e.content)])).toEqual([
      ['a.txt', true],
      ['A (1).txt', true],
      ['.._Reports', false],
      ['.._Reports/Deep', false],
    ])
    const listed = http.get.mock.calls.filter(([url]) => String(url).endsWith('/files')).map(([, o]) => (o as { params: unknown }).params)
    expect(listed).toEqual([{ folder: id(2) }, { folder: id(3) }])
  })

  it('stops when a chosen folder is no longer behind the link', async () => {
    await serve([])
    await expect(downloadPublicZip('tok', { files: [], folders: [{ id: id(2) }] }, 'x', vi.fn())).rejects.toBeInstanceOf(PublicLinkError)
  })
})
