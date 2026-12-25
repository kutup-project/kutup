import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const streamingAvailable = vi.fn<() => Promise<boolean>>()
const openWorkerDownload = vi.fn()
vi.mock('../stream/page', () => ({ streamingAvailable: () => streamingAvailable(), newStreamId: () => 'id' }))
vi.mock('./workerDownload', () => ({ openWorkerDownload: (...args: unknown[]) => openWorkerDownload(...args) }))

import { BlobDownloadTooLarge, MEMORY_DOWNLOAD_BYTES, openDownloadSink } from './streamDownload'

const BLOCK = 16 * 1024 * 1024
const block = (n: number) => new Uint8Array(BLOCK).fill(n)
let saved: Blob[] = []

beforeEach(() => {
  saved = []
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (blob: Blob) => (saved.push(blob), 'blob:x'), revokeObjectURL: () => {} }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  streamingAvailable.mockReset()
  openWorkerDownload.mockReset()
})

function workerDownload() {
  const got: number[] = []
  return { got, write: vi.fn(async (b: Uint8Array) => void got.push(b[0])), finalize: vi.fn(async () => {}), abort: vi.fn(async () => {}) }
}

describe('a download without the save picker', () => {
  it('saves a small file from memory without the worker', async () => {
    const sink = await openDownloadSink({ filename: 'a.bin' })
    await sink.write(block(1))
    await sink.finalize()
    expect(saved[0].size).toBe(BLOCK)
    expect(streamingAvailable).not.toHaveBeenCalled()
  })

  it('hands a large one to the worker, all its blocks in order', async () => {
    const download = workerDownload()
    streamingAvailable.mockResolvedValue(true)
    openWorkerDownload.mockResolvedValue(download)
    const sink = await openDownloadSink({ filename: 'a.bin', expectedPlainSize: 1e12, blobFallbackMaxBytes: BLOCK })
    const count = MEMORY_DOWNLOAD_BYTES / BLOCK + 3
    for (let n = 1; n <= count; n++) await sink.write(block(n), count * BLOCK)
    await sink.finalize()
    expect(openWorkerDownload).toHaveBeenCalledExactlyOnceWith('a.bin', count * BLOCK)
    expect(download.got).toEqual(Array.from({ length: count }, (_, i) => i + 1))
    expect(download.finalize).toHaveBeenCalled()
    expect(saved).toEqual([])
  })

  it('keeps every byte in memory when the worker does not start', async () => {
    streamingAvailable.mockResolvedValue(true)
    openWorkerDownload.mockResolvedValue(null)
    const sink = await openDownloadSink({ filename: 'a.bin', blobFallbackMaxBytes: 6 * BLOCK })
    for (let n = 1; n <= 6; n++) await sink.write(block(n))
    await sink.finalize()
    expect(saved[0].size).toBe(6 * BLOCK)
    expect(openWorkerDownload).toHaveBeenCalledTimes(1)
  })

  it('with no worker, refuses a file over the limit: at once when its size is known, else as it passes it', async () => {
    streamingAvailable.mockResolvedValue(false)
    await expect(openDownloadSink({ filename: 'a.bin', expectedPlainSize: 100, blobFallbackMaxBytes: 99 })).rejects.toThrow(BlobDownloadTooLarge)
    const sink = await openDownloadSink({ filename: 'a.bin', blobFallbackMaxBytes: 5 * BLOCK })
    for (let n = 1; n <= 5; n++) await sink.write(block(n))
    await expect(sink.write(block(6))).rejects.toThrow(BlobDownloadTooLarge)
  })
})
