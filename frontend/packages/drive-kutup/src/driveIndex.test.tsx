import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DriveFile, Folder } from '@kutup/drive-core/model'

const folder = (id: string, over = {}) => ({ id, name: id, key: new Uint8Array(32), keyEpoch: 1, source: 'owned', ...over }) as unknown as Folder
const file = (name: string | null) => ({ id: name ?? 'x', name }) as unknown as DriveFile
const mine = [folder('Trip'), folder('Days'), folder('New'), folder('Locked', { key: null })]
const theirs = folder('Theirs', { source: 'remote', remoteShareId: 's1' })
const tree = { all: [...mine, theirs] }
const loadAllFiles = vi.fn<(...args: unknown[]) => Promise<Map<string, DriveFile[]>>>()
const loadFolderFiles = vi.fn((f: Folder) => Promise.resolve([file(`${f.id}.txt`)]))
vi.mock('@kutup/drive-core/folders', () => ({ useFolders: () => ({ data: tree, isPending: false }) }))
vi.mock('@kutup/drive-core/identity', () => ({ useDriveIdentity: () => ({ data: { accountId: 'me' } }) }))
vi.mock('@kutup/drive-core/files', () => ({
  allFilesKey: ['files', 'all'],
  folderFilesKey: (f: Folder) => ['files', f.id],
  loadAllFiles: (...args: unknown[]) => loadAllFiles(...args),
  loadFolderFiles: (f: Folder) => loadFolderFiles(f),
}))
const { useDriveIndex } = await import('./driveIndex')

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
const render = (enabled: boolean, queryClient = client()) =>
  renderHook(() => useDriveIndex(enabled), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  })
const names = (found: { folder: Folder; file: DriveFile }[]) => found.map((f) => `${f.folder.id}/${f.file.name}`).sort()

beforeEach(() => {
  loadAllFiles.mockReset()
  loadFolderFiles.mockClear()
})

describe('what search looks through', () => {
  it('is listed in one request, and only what that leaves out by itself', async () => {
    loadAllFiles.mockResolvedValue(new Map([['Trip', [file('a.txt'), file(null)]], ['Days', []]]))
    const { result, rerender } = render(true)
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(loadAllFiles).toHaveBeenCalledOnce()
    // On another server, and one shared since the list; not the empty or the locked one.
    expect(loadFolderFiles.mock.calls.map(([f]) => f.id).sort()).toEqual(['New', 'Theirs'])
    expect(names(result.current.files)).toEqual(['New/New.txt', 'Theirs/Theirs.txt', 'Trip/a.txt'])
    // The same list between renders: what is made from it is not made again.
    const before = result.current.files
    rerender()
    expect(result.current.files).toBe(before)
  })

  it('says when the files could not be listed', async () => {
    loadAllFiles.mockRejectedValue(new Error('offline'))
    const { result } = render(true)
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(loadFolderFiles.mock.calls.map(([f]) => f.id)).toEqual(['Theirs'])
  })

  it('asks for nothing until it is used', () => {
    const { result } = render(false)
    expect(result.current).toMatchObject({ files: [], loading: false })
    expect(loadAllFiles).not.toHaveBeenCalled()
    expect(loadFolderFiles).not.toHaveBeenCalled()
  })
})
