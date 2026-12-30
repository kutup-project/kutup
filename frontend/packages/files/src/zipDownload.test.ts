import { unzipSync } from 'fflate'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DriveObjectToOpen } from '@kutup/crypto'

const written: Uint8Array[] = []
const sink = { write: vi.fn(async (b: Uint8Array) => void written.push(b.slice())), finalize: vi.fn(async () => {}), abort: vi.fn(async () => {}) }
const openDownloadSink = vi.fn(async (_opts: unknown) => sink)
const fetched = vi.fn()
class BlobDownloadTooLarge extends Error {}

vi.mock('@kutup/session/apiBase', () => ({ resolveApiBase: async () => 'https://api' }))
vi.mock('./stream/limits', () => ({ driveStreamLimits: async () => ({ blobFallbackMaxBytes: 1 }) }))
vi.mock('./download/streamDownload', () => ({
  get BlobDownloadTooLarge() {
    return BlobDownloadTooLarge
  },
  openDownloadSink: (opts: unknown) => openDownloadSink(opts),
}))
vi.mock('./download/fetchDecrypt', () => ({ fetchDecryptedChunks: (url: string) => fetched(url) }))

import { downloadAsZip, FsaRequiredError, saveZip, treeEntries, type ZipFile } from './zipDownload'

const file = (id: string, name: string): ZipFile => ({ id, name, size: 4, fileKey: new Uint8Array(32), expected: {} as DriveObjectToOpen })
async function* blocks(...parts: number[][]) {
  for (const part of parts) yield { plain: Uint8Array.from(part) }
}

beforeEach(() => {
  written.length = 0
  vi.clearAllMocks()
  openDownloadSink.mockResolvedValue(sink)
})

describe('downloadAsZip', () => {
  it('writes every file whole, folders, Turkish names and empty ones too', async () => {
    fetched.mockImplementation((url: string) => (url.includes('/empty/') ? blocks() : blocks([1, 2], [3, 4])))
    const progress = vi.fn()
    await downloadAsZip([file('a', 'Tatil/ığdır.bin'), file('empty', 'boş.txt')], 'Klasör', 'token', progress)
    const zip = unzipSync(Uint8Array.from(written.flatMap((part) => [...part])))
    expect(Object.fromEntries(Object.entries(zip).map(([name, bytes]) => [name, [...bytes]]))).toEqual({ 'Tatil/ığdır.bin': [1, 2, 3, 4], 'boş.txt': [] })
    expect(openDownloadSink).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ filename: 'Klasör.zip', expectedPlainSize: 8 }))
    expect(progress.mock.calls).toEqual([[1, 2], [2, 2]])
    expect(sink.finalize).toHaveBeenCalledOnce()
  })

  it("keeps a name from meaning a folder above, whatever its owner called it", async () => {
    fetched.mockImplementation(() => blocks([1]))
    await downloadAsZip([file('a', '../../evil.exe'), file('b', '..\\win.exe'), file('c', 'Trip/..'), file('d', '.env')], 'x', 'token', () => {})
    const zip = unzipSync(Uint8Array.from(written.flatMap((part) => [...part])))
    expect(Object.keys(zip)).toEqual(['_/_/evil.exe', '.._win.exe', 'Trip/_', '.env'])
  })

  it('asks where to save first, keeps empty folders, and saves nothing when there is nothing', async () => {
    const opts = { blobFallbackMaxBytes: async () => 1, onProgress: vi.fn() }
    const entries = vi.fn(async () => {
      expect(openDownloadSink).toHaveBeenCalledOnce()
      return [{ path: 'Empty' }, { path: 'Trip/a', content: () => (async function* () { yield Uint8Array.of(1) })() }]
    })
    await expect(saveZip('x', entries, opts)).resolves.toBe('done')
    expect(Object.keys(unzipSync(Uint8Array.from(written.flatMap((part) => [...part]))))).toEqual(['Empty/', 'Trip/a'])
    // Folders are not counted as files.
    expect(opts.onProgress.mock.calls).toEqual([[1, 1]])
    sink.finalize.mockClear()
    await expect(saveZip('x', async () => [], opts)).resolves.toBe('empty')
    expect(sink.finalize).not.toHaveBeenCalled()
    expect(sink.abort).toHaveBeenCalled()
  })

  it('puts what a file leaves with beside it, a picture two notes share once, each file counted once', async () => {
    const onProgress = vi.fn()
    const note = (path: string, ...pictures: string[]) => ({
      path,
      members: async () => [{ path: 'as-exported.md', bytes: Uint8Array.of(1) }, ...pictures.map((p) => ({ path: `assets/${p}`, bytes: Uint8Array.of(2) }))],
    })
    await saveZip('x', async () => [note('Trip/a.md', 'p.png', 'q.png'), note('Trip/b.md', 'p.png'), note('c.md', 'p.png')], { blobFallbackMaxBytes: async () => 1, onProgress })
    const zip = unzipSync(Uint8Array.from(written.flatMap((part) => [...part])))
    expect(Object.keys(zip)).toEqual(['Trip/a.md', 'Trip/assets/p.png', 'Trip/assets/q.png', 'Trip/b.md', 'c.md', 'assets/p.png'])
    expect(onProgress.mock.calls).toEqual([[1, 3], [2, 3], [3, 3]])
  })

  it('lays out folders with all below them, a taken name numbered, what does not open left out and counted', async () => {
    const files: Record<string, (string | null)[]> = { Trip: ['a.md', null], Days: ['b.md'], Locked: ['never.md'] }
    const below: Record<string, string[]> = { Trip: ['Days', 'Locked'] }
    const made = await treeEntries(
      { files: ['trip'], folders: ['Trip'] },
      {
        nameOf: (folder: string) => (folder === 'Locked' ? null : folder),
        below: (folder) => below[folder] ?? [],
        filesIn: async (folder) => files[folder],
        entry: (name: string | null) => (name ? { name, content: () => (async function* () {})() } : null),
      },
    )
    expect(made.entries.map((e) => e.path)).toEqual(['trip', 'Trip (1)', 'Trip (1)/a.md', 'Trip (1)/Days', 'Trip (1)/Days/b.md'])
    expect(made.skipped).toBe(2)
  })

  it('drops the ZIP when a file fails, never finishing a cut one', async () => {
    fetched.mockImplementation(async function* () {
      yield { plain: Uint8Array.of(1) }
      throw new Error('bad block')
    })
    await expect(downloadAsZip([file('a', 'a.bin')], 'x', 'token', () => {})).rejects.toThrow('bad block')
    expect(sink.finalize).not.toHaveBeenCalled()
    expect(sink.abort).toHaveBeenCalled()
  })

  it('says when the browser cannot hold a ZIP this large', async () => {
    openDownloadSink.mockRejectedValue(new BlobDownloadTooLarge())
    await expect(downloadAsZip([file('a', 'a.bin')], 'x', 'token', () => {})).rejects.toThrow(FsaRequiredError)
  })
})
