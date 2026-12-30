// Kutup's DocumentStore makes the calls the file page and the editors made
// before the store (the sealing and requests under them are unchanged and
// tested where they live: snapshots, kutupStates, drive-core).

import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DriveFile, Folder } from '@kutup/drive-core/model'
import { filesKey } from '@kutup/drive-core/files'
import type { MadeThumbnails } from '@kutup/files/thumbnails'
import { kutupDocumentStore } from './kutupStore'
import type { OpenDocument } from './store'

const m = vi.hoisted(() => ({
  rekeyFile: vi.fn(),
  currentContentOf: vi.fn(() => Promise.resolve({ revisionId: 'content-1' })),
  fileKeyAt: vi.fn(() => Promise.resolve(new Uint8Array(32).fill(7))),
  saveFileVersion: vi.fn(() => Promise.resolve({ id: 'v9', seqAtSnapshot: 12 })),
  loadVersionBytes: vi.fn(() => Promise.resolve(new Uint8Array([1, 2]))),
  currentContent: vi.fn(),
  contentAt: vi.fn(),
  versionToOpen: vi.fn(),
  listVersions: vi.fn(() => Promise.resolve([])),
  patchVersion: vi.fn(() => Promise.resolve({ id: 'v1' })),
  deleteVersion: vi.fn(() => Promise.resolve(undefined)),
  uploadAsset: vi.fn(() => Promise.resolve(undefined)),
  fetchAsset: vi.fn(() => Promise.resolve(new Uint8Array([9]))),
  storeThumbnails: vi.fn(() => Promise.resolve(true)),
  jobs: [] as Array<() => Promise<boolean>>,
  kutupStates: vi.fn(() => ({})),
  kutupCrypto: vi.fn((options: { fileKeyAt?: (generation: number) => Promise<Uint8Array> }) => ({ options })),
  get: vi.fn(() => Promise.resolve({ data: {} })),
  stateCommitter: vi.fn(() => 'committer'),
}))

vi.mock('@kutup/drive-core/rekey', () => ({ rekeyFile: m.rekeyFile }))
vi.mock('@kutup/drive-core/keyring', () => ({ currentContentOf: m.currentContentOf, fileKeyAt: m.fileKeyAt }))
vi.mock('@kutup/drive-core/metadataCommit', () => ({ stateCommitter: m.stateCommitter }))
vi.mock('@kutup/drive-core/thumbnailQueue', () => ({ enqueueThumbnail: (_fileId: string, job: () => Promise<boolean>) => m.jobs.push(job) }))
vi.mock('@kutup/drive-core/thumbnails', () => ({ storeThumbnails: m.storeThumbnails }))
vi.mock('@kutup/collab/api', () => ({ listVersions: m.listVersions, patchVersion: m.patchVersion, deleteVersion: m.deleteVersion }))
vi.mock('@kutup/collab/whiteboardAssets', () => ({ uploadAsset: m.uploadAsset, fetchAsset: m.fetchAsset }))
vi.mock('@kutup/collab/kutupStates', () => ({ kutupStates: m.kutupStates }))
vi.mock('@kutup/collab/kutupCrypto', () => ({ kutupCrypto: m.kutupCrypto }))
vi.mock('@kutup/drive-core/identityPins', () => ({ accountAuthorityVerdict: 'authority' }))
vi.mock('@kutup/drive-core/accountName', () => ({ accountNameOfKey: 'names' }))
vi.mock('@kutup/session/client', () => ({ default: { get: m.get } }))
vi.mock('@kutup/session/apps', () => ({ getAppDirectory: () => ({ editor: 'https://editor.example' }) }))
vi.mock('./snapshots', () => ({ saveFileVersion: m.saveFileVersion, loadVersionBytes: m.loadVersionBytes }))
vi.mock('./content', () => ({ currentContent: m.currentContent, contentAt: m.contentAt, versionToOpen: m.versionToOpen }))

const fileKey = new Uint8Array(32).fill(1)

function folderOf(over: Partial<Folder> = {}): Folder {
  return { id: 'c1', source: 'owned', key: new Uint8Array(32), keyEpoch: 2, canUpload: true, ...over } as unknown as Folder
}

function fileOf(over: Partial<DriveFile> = {}): DriveFile {
  return {
    id: 'f1', name: 'board.excalidraw', mimeType: 'application/json', size: 3, collectionId: 'c1',
    fileKey, keyGeneration: 3, keyEpoch: 2, metadataRevision: 5,
    content: { revisionId: 'content-1' }, media: null, metadataRest: {},
    ...over,
  } as unknown as DriveFile
}

const made = { sm: new Uint8Array([1]), lg: new Uint8Array([2]) } as unknown as MadeThumbnails

async function opened(store = kutupDocumentStore(new QueryClient()), folder = folderOf(), file = fileOf(), readOnly = false) {
  const doc = await store.open(folder, file, { editor: true, readOnly })
  if (typeof doc === 'string' || 'rekeyed' in doc) throw new Error(`not opened: ${JSON.stringify(doc)}`)
  return { store, doc }
}

async function drain() {
  for (const job of m.jobs.splice(0)) await job()
}

beforeEach(() => {
  vi.clearAllMocks()
  m.jobs.length = 0
})

describe('kutupDocumentStore: open', () => {
  it("refuses what it can't decrypt: no folder key, no file key or no name", async () => {
    const store = kutupDocumentStore(new QueryClient())
    const open = (folder: Folder, file: DriveFile) => store.open(folder, file, { editor: true, readOnly: false })
    expect(await open(folderOf({ key: null }), fileOf())).toBe('undecryptable')
    expect(await open(folderOf(), fileOf({ fileKey: null }))).toBe('undecryptable')
    expect(await open(folderOf(), fileOf({ name: null }))).toBe('undecryptable')
    // A file shared by itself has no folder key: its own is enough.
    expect(typeof (await open(folderOf({ key: null, source: 'file' }), fileOf()))).toBe('object')
  })

  it("moves an editor's file to its folder's current key first, and lists the folder again", async () => {
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const moved = fileOf({ keyEpoch: 2 })
    m.rekeyFile.mockResolvedValueOnce(moved)
    const store = kutupDocumentStore(queryClient)
    const folder = folderOf()
    const stale = fileOf({ keyEpoch: 1 })
    expect(await store.open(folder, stale, { editor: true, readOnly: false })).toEqual({ rekeyed: moved })
    expect(m.rekeyFile).toHaveBeenCalledWith(folder, stale)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: filesKey('c1') })
  })

  it('leaves a stale key alone for a viewer, a reader and a file on another server', async () => {
    const store = kutupDocumentStore(new QueryClient())
    const stale = fileOf({ keyEpoch: 1 })
    await store.open(folderOf(), stale, { editor: false, readOnly: false })
    await store.open(folderOf({ canUpload: false }), stale, { editor: true, readOnly: true })
    await store.open(folderOf({ source: 'remote', remoteShareId: 's1' }), stale, { editor: true, readOnly: false })
    expect(m.rekeyFile).not.toHaveBeenCalled()
  })

  it("a file here: versions may be deleted, live editing uses this server's routes", async () => {
    const { store, doc } = await opened()
    expect(doc).toMatchObject({ fileId: 'f1', readOnly: false, mayDeleteVersions: true })
    store.crypto(doc)
    // Sealed under the file's current key; senders checked against the identity pins.
    expect(m.kutupCrypto).toHaveBeenLastCalledWith(
      expect.objectContaining({ fileId: 'f1', base: undefined, fileKey, keyGeneration: 3, authority: 'authority', name: 'names' }),
    )
    const [options] = m.kutupCrypto.mock.lastCall ?? []
    expect(await options?.fileKeyAt?.(2)).toEqual(new Uint8Array(32).fill(7))
  })

  it("a file on another server: reached through this one's route, its versions kept", async () => {
    const { store, doc } = await opened(undefined, folderOf({ source: 'remote', remoteShareId: 's1' }))
    expect(doc.mayDeleteVersions).toBe(false)
    store.crypto(doc)
    expect(m.kutupCrypto).toHaveBeenLastCalledWith(expect.objectContaining({ base: '/drive/federation/folder-shares/s1/files/f1' }))
  })

  it('only takes documents it opened', () => {
    const store = kutupDocumentStore(new QueryClient())
    const foreign: OpenDocument = { fileId: 'f1', readOnly: false, mayDeleteVersions: false }
    expect(() => store.versions(foreign)).toThrow()
    expect(() => store.crypto(foreign)).toThrow()
  })
})

describe('kutupDocumentStore: content', () => {
  it('loads the file as stored, against what its metadata commits to', async () => {
    const { store, doc } = await opened()
    expect(await store.loadFile(doc)).toEqual(new Uint8Array([1, 2]))
    expect(m.loadVersionBytes).toHaveBeenCalledWith({ revisionId: 'content-1' }, '/drive/files/f1/download')
  })

  it('opens the latest saved version with its log position as the base', async () => {
    m.currentContent.mockResolvedValueOnce({ kind: 'version', versionId: 'v4', seqAtSnapshot: 8, path: '/drive/files/f1/versions/v4/download' })
    m.versionToOpen.mockResolvedValueOnce({ revisionId: 'v4' })
    const { store, doc } = await opened()
    expect(await store.loadCurrent(doc)).toEqual({ bytes: new Uint8Array([1, 2]), base: { versionId: 'v4', seq: 8 } })
    expect(m.loadVersionBytes).toHaveBeenCalledWith({ revisionId: 'v4' }, '/drive/files/f1/versions/v4/download')
  })

  it('opens the upload itself when no version holds the content', async () => {
    m.contentAt.mockResolvedValueOnce({ kind: 'original' })
    const { store, doc } = await opened()
    expect(await store.loadAt(doc, null)).toEqual({ bytes: new Uint8Array([1, 2]), base: { versionId: null, seq: 0 } })
  })

  it('saves a whole file as the page did, then binds the thumbnails to that version', async () => {
    const { store, doc } = await opened()
    const bytes = new Uint8Array([4, 5, 6])
    const position = { seq: 12, docKeyId: 4 }
    expect(await store.saveFile(doc, bytes, { label: 'Draft', keepForever: true, position })).toEqual({ id: 'v9', seqAtSnapshot: 12 })
    expect(m.saveFileVersion).toHaveBeenCalledWith(
      {
        fileKey,
        context: { fileId: 'f1', generation: 3 },
        file: { collectionId: 'c1', metadataRevision: 5, metadata: expect.objectContaining({ name: 'board.excalidraw', size: 3 }) },
      },
      bytes,
      { label: 'Draft', keepForever: true, position },
    )
    store.storeThumbnails(doc, 'v9', () => Promise.resolve(made))
    await drain()
    expect(m.storeThumbnails).toHaveBeenCalledWith({ fileId: 'f1', fileKey, keyGeneration: 3, revisionId: 'v9' }, made, 'v9')
  })

  it('lists the folder again after a save', async () => {
    const queryClient = new QueryClient()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const { store, doc } = await opened(kutupDocumentStore(queryClient))
    store.saved(doc)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: filesKey('c1') })
  })
})

describe('kutupDocumentStore: thumbnails', () => {
  it("a note's are bound to the file's content revision", async () => {
    const { store, doc } = await opened(undefined, folderOf(), fileOf({ name: 'notes.md' }))
    store.storeThumbnails(doc, 'state-3', () => Promise.resolve(made))
    await drain()
    expect(m.storeThumbnails).toHaveBeenCalledWith({ fileId: 'f1', fileKey, keyGeneration: 3, revisionId: 'content-1' }, made, 'state-3')
  })

  it('none from a reader, for a file on another server, or with nothing drawn', async () => {
    const draw = vi.fn(() => Promise.resolve(made))
    const reader = await opened(undefined, folderOf({ canUpload: false }), fileOf(), true)
    reader.store.storeThumbnails(reader.doc, 'v1', draw)
    const remote = await opened(undefined, folderOf({ source: 'remote', remoteShareId: 's1' }))
    remote.store.storeThumbnails(remote.doc, 'v1', draw)
    expect(m.jobs).toHaveLength(0)
    expect(draw).not.toHaveBeenCalled()

    const here = await opened()
    here.store.storeThumbnails(here.doc, 'v1', () => Promise.resolve(null))
    await drain()
    expect(m.storeThumbnails).not.toHaveBeenCalled()
  })
})

describe('kutupDocumentStore: versions, states and pictures', () => {
  it('lists, labels and deletes versions through the file’s route', async () => {
    const remote = await opened(undefined, folderOf({ source: 'remote', remoteShareId: 's1' }))
    await remote.store.versions(remote.doc)
    await remote.store.labelVersion(remote.doc, 'v1', { label: 'A', keepForever: true })
    const base = '/drive/federation/folder-shares/s1/files/f1'
    expect(m.listVersions).toHaveBeenCalledWith('f1', base)
    expect(m.patchVersion).toHaveBeenCalledWith('f1', 'v1', { label: 'A', keepForever: true }, base)
    const here = await opened()
    await here.store.deleteVersion(here.doc, 'v1')
    expect(m.deleteVersion).toHaveBeenCalledWith('f1', 'v1')
  })

  it("keeps a note's states with kutupStates, committing the file's metadata", async () => {
    const { store, doc } = await opened(undefined, folderOf(), fileOf({ name: 'notes.md' }))
    store.states(doc)
    expect(m.stateCommitter).toHaveBeenCalledWith(expect.objectContaining({ fileKey, context: { fileId: 'f1', generation: 3 } }))
    expect(m.kutupStates).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'f1', base: undefined, fileKey, keyGeneration: 3, commitState: 'committer' }),
    )
  })

  it("stores and reads pictures as the file's sealed assets", async () => {
    const { store, doc } = await opened()
    const bytes = new Uint8Array([3])
    await store.assets.put(doc, 'a1', bytes)
    expect(m.uploadAsset).toHaveBeenCalledWith({ fileId: 'f1', assetId: 'a1', generation: 3 }, bytes, fileKey, undefined)
    expect(await store.assets.get(doc, 'a1')).toEqual(new Uint8Array([9]))
    expect(m.fetchAsset).toHaveBeenCalledWith({ fileId: 'f1', assetId: 'a1', generation: 3 }, fileKey, expect.any(Function), undefined)
  })

  it('tells a blocked socket from an outage by an ordinary request', async () => {
    const store = kutupDocumentStore(new QueryClient())
    expect(await store.reachable()).toBe(true)
    expect(m.get).toHaveBeenCalledWith('/auth/settings')
    m.get.mockRejectedValueOnce(new Error('offline'))
    expect(await store.reachable()).toBe(false)
  })

  it('opens office documents in the editor app', () => {
    expect(kutupDocumentStore(new QueryClient()).officeOrigin).toBe('https://editor.example')
  })
})
