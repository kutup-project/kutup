import { beforeEach, describe, expect, it, vi } from 'vitest'

// A failed open is not kept (docs/plans/drive-source.md): the next listing
// opens the row again, while a refusal refuses on every try.
const get = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@kutup/session/client', () => ({ default: { get: (...args: unknown[]) => get(...args) } }))
const openFileRecordV1 = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('@kutup/crypto', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openFileRecordV1: (...args: unknown[]) => openFileRecordV1(...args),
}))
vi.mock('./keyring', () => ({ folderKeyAt: () => Promise.resolve(new Uint8Array(32)) }))
const acceptFileMetadata = vi.fn<(...args: unknown[]) => Promise<unknown>>()
vi.mock('./metadataGuard', () => ({ acceptFileMetadata: (...args: unknown[]) => acceptFileMetadata(...args) }))

const { loadFolderFiles } = await import('./files')

const folder = { id: 'c1', source: 'owned', key: new Uint8Array(32), keyEpoch: 1 } as never
let n = 0
function row() {
  n += 1
  return {
    id: `f${n}`, collectionId: 'c1', keyEpoch: 1, keyGeneration: 1, metadataRevision: 2,
    fileKeyEnvelope: `k${n}`, metadataEnvelope: `m${n}`, createdAt: '2026-12-08T00:00:00Z', thumbnails: {},
  }
}
const opened = { fileKey: new Uint8Array(32), metadata: { name: 'İstanbul.txt', mimeType: 'text/plain', size: 5 } }

beforeEach(() => {
  get.mockReset()
  openFileRecordV1.mockReset()
  acceptFileMetadata.mockReset()
})

describe('the file name cache', () => {
  it('opens a row again after it failed once', async () => {
    const r = row()
    get.mockResolvedValue({ data: [r] })
    openFileRecordV1.mockRejectedValueOnce(new Error('passing')).mockResolvedValue(opened)
    acceptFileMetadata.mockResolvedValue(undefined)
    expect((await loadFolderFiles(folder))[0].name).toBeNull()
    expect((await loadFolderFiles(folder))[0].name).toBe('İstanbul.txt')
    // Opened once it worked: a third listing reads the cache.
    await loadFolderFiles(folder)
    expect(openFileRecordV1).toHaveBeenCalledTimes(2)
  })

  it('refuses older metadata on every try', async () => {
    const r = row()
    get.mockResolvedValue({ data: [r] })
    openFileRecordV1.mockResolvedValue(opened)
    acceptFileMetadata.mockRejectedValue(new Error('older than seen'))
    expect((await loadFolderFiles(folder))[0].name).toBeNull()
    expect((await loadFolderFiles(folder))[0].name).toBeNull()
    expect(acceptFileMetadata).toHaveBeenCalledTimes(2)
  })
})
