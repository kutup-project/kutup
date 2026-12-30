// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DriveFile, Folder } from '@kutup/drive-core/model'
import type { ZipEntry } from '@kutup/files/zipDownload'

const saved: { name: string; entries: ZipEntry[] } = { name: '', entries: [] }
const listed: Record<string, DriveFile[]> = {}
vi.mock('@kutup/files/zipDownload', async (original) => ({
  ...(await original<object>()),
  saveZip: async (name: string, entries: () => Promise<ZipEntry[]>) => {
    saved.name = name
    saved.entries = await entries()
    return saved.entries.length ? 'done' : 'empty'
  },
}))
vi.mock('@kutup/drive-core/files', () => ({ loadFolderFiles: (folder: Folder) => Promise.resolve(listed[folder.id] ?? []) }))
vi.mock('@kutup/drive-core/keyring', () => ({ currentContentOf: vi.fn(), fileKeyAt: vi.fn() }))
vi.mock('@kutup/session/client', () => ({ freshAccessToken: () => Promise.resolve('token') }))
vi.mock('../content', () => ({
  currentContent: vi.fn(),
  readFile: (_folder: Folder, file: DriveFile) => Promise.resolve(new Blob([`text of ${file.name}, ![p](kutup:asset/img-1)`])),
  readRevision: vi.fn(),
  versionToOpen: vi.fn(),
}))
vi.mock('./embedded', async () => ({
  ...(await vi.importActual<object>('./exported')),
  exportEmbedded: (_folder: Folder, file: DriveFile) =>
    Promise.resolve(file.name === 'plain.md' ? null : [{ path: file.name!, bytes: Uint8Array.of(1) }, { path: 'assets/1.png', bytes: Uint8Array.of(2) }]),
}))
const { downloadFolderZip, downloadSelectionZip } = await import('./downloads')

const folder = (id: string, over = {}) => ({ id, name: id, key: new Uint8Array(32), source: 'owned', ...over }) as unknown as Folder
const file = (name: string | null) => ({ id: name ?? 'x', name, fileKey: name ? new Uint8Array(32) : null }) as unknown as DriveFile
const children: Record<string, Folder[]> = { Trip: [folder('Days'), folder('Locked', { key: null })], Days: [folder('Monday')] }
const below = (id: string) => children[id] ?? []

beforeEach(() => {
  for (const id of Object.keys(listed)) delete listed[id]
})

describe('a ZIP of folders', () => {
  it('has a folder’s files at the top and every folder below it, a note with its pictures', async () => {
    Object.assign(listed, { Trip: [file('a.pdf'), file(null)], Monday: [file('note.md'), file('plain.md')] })
    await expect(downloadFolderZip(folder('Trip'), below, vi.fn())).resolves.toEqual({ result: 'done', skipped: 2 })
    expect(saved.name).toBe('Trip')
    expect(saved.entries.map((e) => e.path)).toEqual(['a.pdf', 'Days', 'Days/Monday', 'Days/Monday/note.md', 'Days/Monday/plain.md'])
    const [note, plain] = saved.entries.slice(3)
    expect((await note.members!()).map((m) => m.path)).toEqual(['note.md', 'assets/1.png'])
    expect(new TextDecoder().decode((await plain.members!())[0].bytes)).toContain('text of plain.md')
  })

  it('puts selected folders under their names beside the selected files', async () => {
    Object.assign(listed, { Days: [file('b.pdf')] })
    await downloadSelectionZip([{ folder: folder('Trip'), file: file('a.pdf') }, { folder: folder('Days') }], below, 'Kutup', vi.fn())
    expect(saved.entries.map((e) => e.path)).toEqual(['a.pdf', 'Days', 'Days/b.pdf', 'Days/Monday'])
  })

  it('is empty when no folder has a file', async () => {
    await expect(downloadFolderZip(folder('Trip'), below, vi.fn())).resolves.toMatchObject({ result: 'empty' })
  })
})
