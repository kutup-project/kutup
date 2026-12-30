// The file page against a fake DocumentStore and fake sources: what it asks
// the store for as it opens, saves and restores, whatever keeps the content.

import { forwardRef, useImperativeHandle } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DriveSourceProvider, SessionSourceProvider } from '@kutup/drive-source/provider'
import { configureClient } from '@kutup/session/client'
import type { SessionSource } from '@kutup/drive-source/session'
import type { DriveSource, FileView, FolderView } from '@kutup/drive-source/source'
import type { CollabCrypto } from '@kutup/collab/crypto'
import type { OfficePresence } from './office/OfficeEditor'
import type { DocumentStore, DocumentVersion, OpenDocument } from './store'
import type { FileChrome } from './fileChrome'
import { DocumentStoreProvider } from './storeContext'
import { FileEditorPage } from './FileEditorPage'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), loading: vi.fn(() => 'toast'), warning: vi.fn() } }))
vi.mock('@kutup/session/uiPreferences', () => ({ useAccountUiPreferences: () => undefined }))
// Its licence links read the app directory, which a test has none of.
vi.mock('./office/EditorNotice', () => ({ EditorNotice: () => null }))
vi.mock('./useCursorColor', () => ({ useCursorColor: () => ['#336699', () => undefined] }))
// A digest of the bytes themselves is enough to tell contents apart here.
vi.mock('@kutup/crypto/hash', () => ({ hash: (bytes: Uint8Array) => Promise.resolve(bytes.slice()) }))
// The editors themselves are not under test: each shows what it was given.
vi.mock('./dispatch', () => ({
  TextCollabEditor: (props: { doc: OpenDocument; initialContent?: string; readOnly?: boolean }) => (
    <div data-testid="text-editor" data-doc={props.doc.fileId} data-read-only={String(Boolean(props.readOnly))}>
      {props.initialContent}
    </div>
  ),
  OfficeEditor: (props: {
    initialBytes: Uint8Array
    collab: CollabCrypto | null
    presence: OfficePresence | null
    onOutdated?: (base?: { versionId: string; seq: number }) => void
  }) => (
    <div
      data-testid="office-editor"
      data-collab={props.collab === collab ? 'store' : 'other'}
      data-presence={JSON.stringify(props.presence)}
    >
      {new TextDecoder().decode(props.initialBytes)}
      <button type="button" onClick={() => props.onOutdated?.({ versionId: 'v5', seq: 3 })}>
        moved on
      </button>
    </div>
  ),
  WhiteboardEditor: forwardRef<unknown, { initialBytes: Uint8Array }>(function Whiteboard(props, ref) {
    useImperativeHandle(ref, () => ({
      save: () => Promise.resolve({ bytes: new TextEncoder().encode('scene-2') }),
      hasUnsavedChanges: () => false,
    }))
    return <div data-testid="whiteboard-editor">{new TextDecoder().decode(props.initialBytes)}</div>
  }),
}))

const doc: OpenDocument = { fileId: 'f1', readOnly: false, mayDeleteVersions: true }
/** The store's live-editing crypto for `doc` (never called here: the editors are stubs). */
const collab = {} as CollabCrypto

function folderOf(over: Partial<FolderView> = {}): FolderView {
  return {
    id: 'c1', name: 'Work', source: 'owned', isRoot: false,
    canUpload: true, canManage: true, canDelete: true, ownerAccount: 'me',
    ...over,
  } as unknown as FolderView
}

function fileOf(name: string, over: Partial<FileView> = {}): FileView {
  return { id: 'f1', name, size: 10, mimeType: 'application/octet-stream', uploaderAccountId: 'me', ...over } as unknown as FileView
}

const versions: DocumentVersion[] = [
  { id: 'v2', kind: 'file', createdAt: '2026-12-08T10:00:00Z', sizeBytes: 7, label: null, keepForever: false, seqAtSnapshot: 0, docKeyId: null },
  { id: 'v1', kind: 'file', createdAt: '2026-12-07T10:00:00Z', sizeBytes: 7, label: null, keepForever: false, seqAtSnapshot: 0, docKeyId: null },
]

function fakeStore(over: Partial<DocumentStore> = {}) {
  return {
    open: vi.fn<DocumentStore['open']>().mockResolvedValue(doc),
    loadCurrent: vi.fn<DocumentStore['loadCurrent']>().mockResolvedValue({ bytes: new TextEncoder().encode('scene-1'), base: { versionId: 'v2', seq: 0 } }),
    loadAt: vi.fn<DocumentStore['loadAt']>().mockResolvedValue({ bytes: new TextEncoder().encode('scene-0'), base: { versionId: 'v1', seq: 0 } }),
    loadFile: vi.fn<DocumentStore['loadFile']>().mockResolvedValue(new TextEncoder().encode('hello')),
    states: vi.fn(),
    crypto: vi.fn<DocumentStore['crypto']>().mockReturnValue(collab),
    saveFile: vi.fn<DocumentStore['saveFile']>().mockResolvedValue({ id: 'v3', seqAtSnapshot: 0 }),
    versions: vi.fn<DocumentStore['versions']>().mockResolvedValue(versions),
    labelVersion: vi.fn(),
    deleteVersion: vi.fn(),
    storeThumbnails: vi.fn<DocumentStore['storeThumbnails']>(),
    assets: { put: vi.fn(), get: vi.fn() },
    saved: vi.fn<DocumentStore['saved']>(),
    isQuotaExceeded: (error: unknown) => error instanceof Error && error.message === 'full',
    officeOrigin: null,
    reachable: vi.fn<DocumentStore['reachable']>().mockResolvedValue(true),
    ...over,
  } satisfies DocumentStore
}

function fakeSource(folder: FolderView, file: FileView): DriveSource {
  const done = { isSuccess: true, isFetching: false, isError: false }
  return {
    useFolders: () => ({ ...done, data: { byId: new Map([[folder.id, folder]]) } }),
    useFolderFiles: () => ({ ...done, data: [file] }),
    useSharedFiles: () => ({ ...done, data: [] }),
    isOpen: () => true,
    isFileOpen: () => true,
    fileAddress: () => ({ kind: 'page' }),
    mayShare: () => false,
    useRenameFile: () => ({ isPending: false, error: null, reset: vi.fn(), mutate: vi.fn() }),
    isNameTaken: () => false,
    usePersonName: () => null,
    downloadFile: vi.fn(),
    downloadFailure: () => 'failed',
    openPlayback: vi.fn(),
    FileHeaderBanner: null,
    ShareDialog: () => null,
  } as unknown as DriveSource
}

const session = {
  accountId: 'me',
  usePresence: () => ({ name: 'me@example.test', color: '#336699' }),
  setCursorColor: vi.fn(),
} as unknown as SessionSource

/** The app's parts of the page: a mark, and back to the file's folder (or the start). */
const chrome: FileChrome = {
  Logo: ({ className }) => <span className={className}>The app</span>,
  useBack: (folder) => ({ to: folder ? `/folders/${folder.id}` : '/', label: `Back to ${folder?.name ?? 'the start'}`, shortLabel: 'Back' }),
}

function open(store: DocumentStore, folder: FolderView, file: FileView) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionSourceProvider session={session}>
        <DriveSourceProvider source={fakeSource(folder, file)}>
          <DocumentStoreProvider store={store}>
            <MemoryRouter initialEntries={[`/file/${folder.id}/${file.id}`]}>
              <Routes>
                <Route path="/file/:cid/:fid" element={<FileEditorPage chrome={chrome} />} />
              </Routes>
            </MemoryRouter>
          </DocumentStoreProvider>
        </DriveSourceProvider>
      </SessionSourceProvider>
    </QueryClientProvider>,
  )
}

// Opened in Drive: the back link stays in it.
configureClient({ clientType: 'web-drive' })

let toast: { error: ReturnType<typeof vi.fn> }
beforeEach(async () => {
  toast = (await import('sonner')).toast as unknown as typeof toast
  vi.clearAllMocks()
})

describe('FileEditorPage against a DocumentStore', () => {
  it('opens a note for editing, seeded with the file as stored', async () => {
    const store = fakeStore()
    const folder = folderOf()
    const file = fileOf('notes.md')
    open(store, folder, file)
    const editor = await screen.findByTestId('text-editor')
    expect(store.open).toHaveBeenCalledWith(folder, file, { editor: true, readOnly: false })
    expect(store.loadFile).toHaveBeenCalledWith(doc)
    expect(store.loadCurrent).not.toHaveBeenCalled()
    expect(editor).toHaveTextContent('hello')
    expect(editor.dataset.doc).toBe('f1')
  })

  it("says so when the store can't open the file, with the app's way back", async () => {
    open(fakeStore({ open: vi.fn<DocumentStore['open']>().mockResolvedValue('undecryptable') }), folderOf(), fileOf('notes.md'))
    expect(await screen.findByText('file.undecryptable')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/folders/c1')
  })

  it("shows the app's mark and its way back in the header", async () => {
    open(fakeStore(), folderOf(), fileOf('notes.md'))
    await screen.findByTestId('text-editor')
    expect(screen.getByText('The app')).toHaveClass('hidden', 'sm:block')
    expect(screen.getByRole('link', { name: 'Back to Work' })).toHaveAttribute('href', '/folders/c1')
  })

  it('opens a file again as the store re-keyed it', async () => {
    const rekeyed = fileOf('notes.md', { size: 11 })
    const openFile = vi.fn<DocumentStore['open']>().mockResolvedValueOnce({ rekeyed }).mockResolvedValueOnce(doc)
    const folder = folderOf()
    open(fakeStore({ open: openFile }), folder, fileOf('notes.md'))
    await screen.findByTestId('text-editor')
    expect(openFile).toHaveBeenCalledTimes(2)
    expect(openFile.mock.calls[1][1]).toBe(rekeyed)
  })

  it('opens a view-only file read-only, with the history and no Save', async () => {
    const store = fakeStore({ open: vi.fn<DocumentStore['open']>().mockResolvedValue({ ...doc, readOnly: true }) })
    open(store, folderOf({ canUpload: false }), fileOf('board.excalidraw'))
    await screen.findByTestId('whiteboard-editor')
    expect(store.open).toHaveBeenCalledWith(expect.anything(), expect.anything(), { editor: true, readOnly: true })
    expect(screen.getByText('editor.viewOnly')).toBeInTheDocument()
    expect(screen.queryByTitle('editor.saveHint')).toBeNull()
  })

  it('opens an office document as a download where the store has no OnlyOffice', async () => {
    const store = fakeStore()
    open(store, folderOf(), fileOf('report.docx'))
    await waitFor(() => expect(store.open).toHaveBeenCalledWith(expect.anything(), expect.anything(), { editor: false, readOnly: false }))
    expect(screen.queryByTestId('office-editor')).toBeNull()
  })

  it('reopens an office document from the version another tab moved its session to', async () => {
    const loadAt = vi.fn<DocumentStore['loadAt']>().mockResolvedValue({ bytes: new TextEncoder().encode('doc-v5'), base: { versionId: 'v5', seq: 3 } })
    const store = fakeStore({ officeOrigin: 'https://editor.example', loadAt })
    open(store, folderOf(), fileOf('report.docx'))
    expect(await screen.findByTestId('office-editor')).toHaveTextContent('scene-1')
    expect(store.open).toHaveBeenCalledWith(expect.anything(), expect.anything(), { editor: true, readOnly: false })
    fireEvent.click(screen.getByText('moved on'))
    await waitFor(() => expect(screen.getByTestId('office-editor')).toHaveTextContent('doc-v5'))
    expect(loadAt).toHaveBeenCalledWith(doc, 'v5')
  })

  it('saves a whiteboard through the store, then its thumbnails', async () => {
    const store = fakeStore()
    open(store, folderOf(), fileOf('board.excalidraw'))
    expect(await screen.findByTestId('whiteboard-editor')).toHaveTextContent('scene-1')
    expect(store.loadCurrent).toHaveBeenCalledWith(doc)
    fireEvent.click(screen.getByTitle('editor.saveHint'))
    await waitFor(() => expect(store.saved).toHaveBeenCalledWith(doc))
    expect(store.saveFile).toHaveBeenCalledWith(doc, new TextEncoder().encode('scene-2'), { label: undefined, keepForever: undefined, position: null })
    expect(store.storeThumbnails).toHaveBeenCalledWith(doc, 'v3', expect.any(Function))
  })

  it('says the storage is full when the store says so', async () => {
    const store = fakeStore({ saveFile: vi.fn<DocumentStore['saveFile']>().mockRejectedValue(new Error('full')) })
    open(store, folderOf(), fileOf('board.excalidraw'))
    await screen.findByTestId('whiteboard-editor')
    fireEvent.click(screen.getByTitle('editor.saveHint'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('editor.quotaSave'))
    expect(store.saved).not.toHaveBeenCalled()
    expect(store.storeThumbnails).not.toHaveBeenCalled()
  })

  it('restores a version from the history: loads it and saves it as the newest', async () => {
    const store = fakeStore()
    open(store, folderOf(), fileOf('board.excalidraw'))
    await screen.findByTestId('whiteboard-editor')
    fireEvent.click(screen.getByTitle('editor.historyTitle'))
    await waitFor(() => expect(store.versions).toHaveBeenCalledWith(doc))
    // The newest is the current content: only the older one restores.
    const restore = await screen.findAllByText('editor.versions.restore')
    fireEvent.click(restore[1])
    fireEvent.click(await screen.findByText('editor.restore.restoreOnly'))
    await waitFor(() => expect(screen.getByTestId('whiteboard-editor')).toHaveTextContent('scene-0'))
    expect(store.loadAt).toHaveBeenCalledWith(doc, 'v1')
    expect(store.saveFile).toHaveBeenCalledWith(doc, new TextEncoder().encode('scene-0'), { label: 'editor.restoredLabel', position: null })
  })
})
