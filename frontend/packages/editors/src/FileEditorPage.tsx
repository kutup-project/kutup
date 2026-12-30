import { ArrowLeft, BookmarkPlus, Check, Download, Eye, History, Save, UserPlus, WifiOff, X } from 'lucide-react'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MutableRefObject, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { lostUnsentEdits } from './replacedNotice'
import { fileKind } from '@kutup/drive-source/kinds'
import { useDriveSource, useSessionSource } from '@kutup/drive-source/context'
import type { DriveSource, FileView, FolderView, PlaybackFallback, SharedWithMeFileView } from '@kutup/drive-source/source'
import { editorKindFor, extensionOf, type EditorKind } from '@kutup/drive-source/editorKind'
import { kindTileSvg } from '@kutup/drive-ui/kindTile'
import { NameDialog } from '@kutup/drive-ui/NameDialog'
import { appUrl } from '@kutup/session/apps'
import { useAccountUiPreferences } from '@kutup/session/uiPreferences'
import { KutupLogo } from '@kutup/ui/components/brand'
import { Button } from '@kutup/ui/components/button'
import { LoadingPanel } from '@kutup/ui/components/states'
import { ThemeToggle } from '@kutup/ui/components/theme-toggle'
import { formatBytes } from '@kutup/ui/lib/format'
import { collabSocketFailures, resetCollabConnectivity, subscribeCollabConnectivity, unsentCollabFrames } from '@kutup/collab/connectivity'
import { renderPdfFirstPageV1 } from '@kutup/files/mediaPreview'
import type { MadeThumbnails } from '@kutup/files/thumbnails'
import { THUMBNAIL_MAX_SIDE } from '@kutup/crypto/thumbnail'
import { hash } from '@kutup/crypto/hash'
import { currentApp, folderPath, openedFrom } from './paths'
import CursorColorPicker from './CursorColorPicker'
import { OfficeEditor, TextCollabEditor, WhiteboardEditor } from './dispatch'
import type { OfficeEditorHandle } from './office/OfficeEditor'
import { EditorNotice } from './office/EditorNotice'
import type { DocumentStore, LogPosition, OpenDocument, SessionBase } from './store'
import { useDocumentStore } from './storeContext'
import { exportScene, thumbnailsOfDrawing, thumbnailsOfPicture } from './thumbnails/make'
import RestoreConfirmDialog, { type RestoreChoice } from './versions/RestoreConfirmDialog'
import VersionHistoryPanel from './versions/VersionHistoryPanel'
import { chooseViewer } from './viewers/dispatch'
import { useCursorColor } from './useCursorColor'
import type { WhiteboardEditorHandle } from './whiteboard/WhiteboardEditor'

/**
 * Decrypted content lives entirely in tab memory, so a large picture or PDF
 * would take the tab down. Anything larger is downloaded instead of opened.
 * Video and audio stream instead, whatever their size.
 */
const MAX_OPEN_BYTES = 100 * 1024 * 1024

type Opened =
  | { kind: 'text'; initialText: string }
  /** `base`: the version the bytes came from and its log position (the office
   *  session's base); `resetBase`: claim it anew (after a restore). */
  | { kind: 'office' | 'whiteboard'; bytes: Uint8Array; base?: SessionBase; resetBase?: boolean }
  | { kind: 'viewer'; blobUrl: string; mimeType: string }
  /** Nothing in the browser opens it: offer the download. */
  | { kind: 'none' }

type Failure = 'notFound' | 'undecryptable' | 'tooLarge' | 'mediaTooLarge' | 'busy' | 'loadFailed' | 'waitingForOwner'

/**
 * `/file/:cid/:fid`: one file, full screen. Notes and code open in the
 * collaborative text editor, office documents in OnlyOffice, whiteboards in
 * Excalidraw; images, PDFs and media in a viewer; anything else offers its
 * download. Keyed by the file, so moving to another file starts afresh.
 *
 * `/shared/file/:fid` (`shared`): a file someone shared by itself
 * (docs/plans/drive-file-sharing.md). It opens with its own key; there is no
 * folder behind it.
 */
/** Refused connection attempts in a row before asking whether the network is why. */
const LIVE_BLOCKED_AFTER = 3

/**
 * Whether this network blocks the live editing socket: several attempts in
 * a row never opened, yet the server answers an ordinary request. An editor
 * whose changes cannot leave the page must not look as if it were saving, so
 * the file is shown as it was last saved, read-only, until a socket opens.
 */
type LiveEditing = 'live' | 'blocked' | 'blockedWithEdits'

function useLiveEditingBlocked(store: DocumentStore): LiveEditing {
  const failures = useSyncExternalStore(subscribeCollabConnectivity, collabSocketFailures)
  const [state, setState] = useState<LiveEditing>('live')
  useEffect(() => {
    if (failures === 0) {
      setState('live')
      return
    }
    if (failures < LIVE_BLOCKED_AFTER || state !== 'live') return
    let alive = true
    // The server not answering either is an outage, not a blocked socket.
    void store.reachable().then((reachable) => {
      // Edits still waiting to be sent stay where they are: rebuilding the
      // editor read-only would throw them away. They go out if the socket
      // opens after all.
      if (reachable && alive) setState(unsentCollabFrames() > 0 ? 'blockedWithEdits' : 'blocked')
    })
    return () => {
      alive = false
    }
  }, [failures, state, store])
  return state
}

export function FileEditorPage({ shared = false }: { shared?: boolean }) {
  const { cid = '', fid = '' } = useParams()
  // Outside Drive's shell, with its own theme switch.
  useAccountUiPreferences()
  return shared ? <SharedFile key={`shared/${fid}`} fid={fid} /> : <FolderFile key={`${cid}/${fid}`} cid={cid} fid={fid} />
}

/** The file and where it is, as the source lists them, and how far the lists have loaded. */
interface Listed {
  fid: string
  folder: FolderView | undefined
  file: FileView | undefined
  /** A file shared by itself: its share (undefined in a folder). */
  sharedFile: SharedWithMeFileView | undefined
  loaded: boolean
  refetching: boolean
  failed: boolean
}

/** `/file/:cid/:fid`: a file in one of the person's folders. */
function FolderFile({ cid, fid }: { cid: string; fid: string }) {
  const source = useDriveSource()
  const folders = source.useFolders()
  const folder = folders.data?.byId.get(cid)
  const files = source.useFolderFiles(folder)
  return (
    <OpenFile
      listed={{
        fid,
        folder,
        file: files.data?.find((f) => f.id === fid),
        sharedFile: undefined,
        loaded: folders.isSuccess && (Boolean(folder) || !folders.data.pending) && (!folder || !source.isOpen(folder) || files.isSuccess),
        refetching: folders.isFetching || files.isFetching,
        failed: folders.isError || files.isError,
      }}
    />
  )
}

/** `/shared/file/:fid`: a file someone shared by itself (docs/plans/drive-file-sharing.md); there is no folder behind it. */
function SharedFile({ fid }: { fid: string }) {
  const source = useDriveSource()
  const folders = source.useFolders()
  const sharedFiles = source.useSharedFiles()
  const sharedFile = sharedFiles.data?.find((s) => s.file.id === fid)
  return (
    <OpenFile
      listed={{
        fid,
        folder: sharedFile?.container,
        file: sharedFile?.file,
        sharedFile,
        loaded: sharedFiles.isSuccess,
        refetching: folders.isFetching || sharedFiles.isFetching,
        failed: folders.isError || sharedFiles.isError,
      }}
    />
  )
}

/** A folder on another server (federation): its files are reached through this one. */
function onAnotherServer(folder: Pick<FolderView, 'source' | 'remoteShareId' | 'remoteFileShareId'>): boolean {
  return Boolean(folder.remoteFileShareId) || (folder.source === 'remote' && Boolean(folder.remoteShareId))
}

/**
 * Where a file opened in the wrong app goes: its address there, keeping the
 * app it was opened from (`from`) when the address names one.
 */
function leaveFor(url: string): string {
  const from = new URLSearchParams(window.location.search).get('from')
  const next = new URL(url, window.location.href)
  if (from && next.searchParams.has('from')) next.searchParams.set('from', from)
  return next.href
}

function OpenFile({ listed }: { listed: Listed }) {
  const { fid, folder, file, sharedFile } = listed
  // Declared before the hook below, so it runs first for a new file.
  useEffect(() => resetCollabConnectivity(), [fid])
  const store = useDocumentStore()
  const live = useLiveEditingBlocked(store)
  // Read-only only when nothing typed here is still waiting to be sent.
  const liveBlocked = live === 'blocked'
  const { t } = useTranslation()
  const source = useDriveSource()
  const session = useSessionSource()

  // The folder and file as they were when the file opened. The document is
  // what the editors hold: a rename refetches the list, and reopening the
  // document for it would tear the editors' sessions down for nothing.
  // Names and permissions are read live below.
  const [picked, setPicked] = useState<{ folder: FolderView; file: FileView } | null>(null)
  const [opened, setOpened] = useState<Opened | null>(null)
  const [doc, setDoc] = useState<OpenDocument | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  // Bumped to remount a whole-file editor on restored content.
  const [generation, setGeneration] = useState(0)
  // Bumped to reopen the file from its latest version (another tab saved
  // past the point this one opened at).
  const [reopen, setReopen] = useState(0)
  // A live office session started from this version: open it, not the latest.
  const [openAt, setOpenAt] = useState<SessionBase | null>(null)

  useEffect(() => {
    if (picked || !listed.loaded) return
    if (sharedFile?.state === 'waiting') setFailure('waitingForOwner')
    else if (folder && file) {
      // A file has one address: one opened in another app goes there (a
      // link from before, or one typed in).
      const address = source.fileAddress(folder, file)
      if (address.kind === 'url') window.location.replace(leaveFor(address.url))
      else setPicked({ folder, file })
    }
    // A document just created from New may not be in the cached list yet:
    // only a list fresh from the server can say the file is not there.
    else if (!listed.refetching) setFailure(listed.failed ? 'loadFailed' : 'notFound')
  }, [picked, listed.loaded, listed.refetching, listed.failed, folder, file, sharedFile?.state, source])

  useEffect(() => {
    if (!picked) return
    const { folder: container, file: f } = picked
    const name = f.name
    if (!name) {
      setFailure('undecryptable')
      return
    }

    let cancelled = false
    let blobUrl: string | null = null
    let closePlayback: (() => void) | null = null
    const controller = new AbortController()
    void (async () => {
      const remote = onAnotherServer(container)
      // On another server, notes are edited live through this one
      // (docs/plans/collab-federation.md); office documents and whiteboards
      // are not yet.
      const viewer = chooseViewer(name)
      // A PDF you may change opens in ONLYOFFICE's PDF editor; one you may
      // only read (or on another server) in the viewer.
      const kind = editorKindFor(name) ?? (viewer?.kind === 'pdf' && container.canUpload && !remote ? 'office' : null)
      // Office documents open only where the store has an OnlyOffice to open them in.
      const editor = (remote && kind !== 'text') || (kind === 'office' && !store.officeOrigin) ? null : kind
      let document: OpenDocument
      try {
        const result = await store.open(container, f, { editor: editor !== null, readOnly: !container.canUpload })
        if (cancelled) return
        if (result === 'undecryptable' || result === 'waitingForOwner') {
          setFailure(result)
          return
        }
        // Moved to its folder's current key first: open it again as it is now.
        if ('rekeyed' in result) {
          setPicked({ folder: container, file: result.rekeyed })
          return
        }
        document = result
      } catch {
        if (!cancelled) setFailure('loadFailed')
        return
      }
      if (!editor && !viewer) {
        setDoc(document)
        setOpened({ kind: 'none' })
        return
      }
      // Video and audio stream (docs/plans/drive-block-format.md §4): a
      // seek fetches one block, and the file's size doesn't matter.
      if (!editor && (viewer?.kind === 'video' || viewer?.kind === 'audio')) {
        try {
          // A stream that fails before it plays is replaced by a whole download.
          const replaced = (next: PlaybackFallback) => {
            if (cancelled) return
            if (next.kind === 'ready') setOpened({ kind: 'viewer', blobUrl: next.src, mimeType: viewer.mimeType })
            else setFailure(next.kind === 'busy' ? 'busy' : next.kind === 'tooLarge' ? 'mediaTooLarge' : 'loadFailed')
          }
          const playback = await source.openPlayback(container, f, controller.signal, undefined, replaced)
          if (cancelled) {
            if (playback.kind === 'ready') playback.close()
            return
          }
          if (playback.kind === 'ready') {
            closePlayback = playback.close
            setDoc(document)
            setOpened({ kind: 'viewer', blobUrl: playback.src, mimeType: viewer.mimeType })
          } else setFailure(playback.kind === 'busy' ? 'busy' : 'mediaTooLarge')
        } catch {
          if (!cancelled) setFailure('loadFailed')
        }
        return
      }
      if (f.size > MAX_OPEN_BYTES) {
        setFailure('tooLarge')
        return
      }
      try {
        let bytes: Uint8Array
        let base: SessionBase = { versionId: null, seq: 0 }
        if (editor === 'office' || editor === 'whiteboard' || viewer?.kind === 'pdf') {
          // Reopen what was last saved, not the upload (a PDF edited in
          // ONLYOFFICE is saved as versions, and the viewer shows the latest).
          const content = editor === 'office' && openAt ? await store.loadAt(document, openAt.versionId) : await store.loadCurrent(document)
          bytes = content.bytes
          base = content.base
        } else {
          // Notes pick their latest version up themselves; the file as stored
          // only seeds a note that has never been edited.
          bytes = await store.loadFile(document)
        }
        if (cancelled) return
        setDoc(document)
        if (editor === 'text') {
          setOpened({ kind: 'text', initialText: new TextDecoder().decode(bytes) })
        } else if (editor) {
          setOpened({ kind: editor, bytes, base })
        } else if (viewer) {
          blobUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: viewer.mimeType }))
          setOpened({ kind: 'viewer', blobUrl, mimeType: viewer.mimeType })
        }
      } catch {
        if (!cancelled) setFailure('loadFailed')
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
      closePlayback?.()
      if (blobUrl) URL.revokeObjectURL(blobUrl)
    }
  }, [picked, reopen, openAt, store, source])

  // Live: the current name and permissions (a rename shows at once).
  const liveFolder = folder ?? picked?.folder
  const liveFile = file ?? picked?.file
  const name = liveFile?.name

  useEffect(() => {
    if (!name) return
    const previous = document.title
    document.title = `${name} · ${t('app.title')}`
    return () => {
      document.title = previous
    }
  }, [name, t])

  // The tab shows the file's kind (a sheet for a spreadsheet), as the lists do.
  const kind = name ? fileKind(name, liveFile?.mimeType) : null
  useEffect(() => {
    if (!kind) return
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!icon) return
    const previous = { href: icon.href, type: icon.type }
    let current = true
    void kindTileSvg(kind).then((svg) => {
      if (!current) return
      icon.type = 'image/svg+xml'
      icon.href = `data:image/svg+xml,${encodeURIComponent(svg)}`
    }).catch(() => undefined)
    return () => {
      current = false
      icon.href = previous.href
      icon.type = previous.type
    }
  }, [kind])

  if (failure) return <FailurePanel failure={failure} folder={liveFolder} file={liveFile} />
  // An office document: the editor's converter and code download while the
  // file does (hidden, into the cache), instead of after it. First in the
  // tree, so it stays mounted (and its downloads go on) when the editor
  // opens. docs/research/18-web-performance.md.
  const warmType = officeWarmType(file, folder, store.officeOrigin, source)
  const warm = warmType && store.officeOrigin ? (
    <iframe
      key="warm"
      hidden
      aria-hidden
      tabIndex={-1}
      title=""
      src={new URL(`/onlyoffice/inner.html?${new URLSearchParams({ warm: '1', type: warmType }).toString()}`, store.officeOrigin).href}
    />
  ) : null

  if (!opened || !doc || !liveFolder || !liveFile || !name) {
    return (
      <>
        {warm}
        <div className="flex min-h-svh items-center justify-center bg-background">
          <LoadingPanel label={t('file.opening')} />
        </div>
      </>
    )
  }

  // Someone else's file: who shared it with this account, and whose it is.
  const sharer = sharedFile?.sharerAccount ?? (liveFolder.source !== 'owned' ? liveFolder.ownerAccount : null)
  const owner = sharedFile?.ownerAccount ?? sharer

  return (
    <>
      {warm}
      <Workspace
        // The editors take read-only when they are built: rebuild them when
        // this network turns out to block live editing (and when it stops).
        key={`${generation}:${liveBlocked ? 'blocked' : 'live'}`}
        folder={liveFolder}
        file={liveFile}
        name={name}
        opened={opened}
        doc={doc}
        // As the file opened: an editor stays one for the session (the server
        // drops a narrowed share's edits and closes its socket).
        readOnly={!(picked?.folder ?? liveFolder).canUpload || liveBlocked}
        liveBlocked={live !== 'live'}
        unsentEdits={live === 'blockedWithEdits'}
        notice={sharedFile?.state === 'editsWait' && sharedFile.canEdit ? t('file.editsWait') : null}
        // An editor the owner lets share a file shared with them may share it on.
        mayShare={source.mayShare({ folder: liveFolder, file: liveFile }) || Boolean(sharedFile?.canShare && source.isFileOpen(liveFile))}
        sharedBy={sharer && owner ? { sharer, owner } : null}
        mayRename={
          liveFolder.source === 'file'
            ? liveFolder.canUpload
            : liveFolder.canManage || (liveFolder.canDelete && liveFile.uploaderAccountId === session.accountId)
        }
        onRestored={(bytes, base) => {
          if (opened.kind === 'office' || opened.kind === 'whiteboard') {
            setOpenAt(null)
            setOpened({ kind: opened.kind, bytes, base, resetBase: true })
            setGeneration((g) => g + 1)
          }
        }}
        onOutdated={(base, reset, unsavedDrawing) => {
          // Edits not yet stored were made on what was replaced: not kept.
          if (lostUnsentEdits(reset === true, unsentCollabFrames(), unsavedDrawing)) {
            toast.warning(t('file.replacedUnsentLost'), { duration: 20_000 })
          }
          setOpenAt(base ?? null)
          setOpened(null)
          setReopen((n) => n + 1)
        }}
      />
    </>
  )
}

/**
 * The editor files worth fetching ahead for `file`: an office document here
 * (not on another server), on the Office site — elsewhere it is about to
 * move there, and only Office may frame the sandbox.
 */
function officeWarmType(
  file: FileView | undefined,
  folder: FolderView | undefined,
  officeOrigin: string | null,
  source: DriveSource,
): 'docx' | 'xlsx' | 'pptx' | null {
  if (!officeOrigin || !file?.name || !folder || onAnotherServer(folder) || source.fileAddress(folder, file).kind !== 'page') return null
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()
  return ext === 'docx' || ext === 'xlsx' || ext === 'pptx' ? ext : null
}

function useDownload(folder: FolderView | undefined, file: FileView | undefined) {
  const { t } = useTranslation()
  const source = useDriveSource()
  return useCallback(async () => {
    if (!folder || !file) return
    try {
      await source.downloadFile(folder, file)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      toast.error(source.downloadFailure(error) === 'zipTooLarge' ? t('file.zipTooLarge') : t('file.downloadFailed'))
    }
  }, [folder, file, source, t])
}

/**
 * Where the back button goes: to the app the file was opened from (`?from=`,
 * only `drive` or `office`, so the parameter cannot send anyone elsewhere),
 * or else this app's own place for it — Office's home, or the file's folder
 * in Drive.
 */
function useBack(folder: FolderView | undefined): { app: 'drive' | 'office'; path: string; label: string } {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const app = openedFrom(params.get('from')) ?? currentApp()
  if (app === 'office') return { app, path: '/', label: t('file.backToOffice') }
  if (!folder) return { app, path: '/', label: t('file.backToDrive') }
  return {
    app,
    path: folderPath(folder),
    label: t('file.backTo', {
      folder: folder.isRoot ? t('file.myFiles') : folder.source === 'file' ? t('file.sharedWithMe') : folder.name,
    }),
  }
}

/** A link back: within this app, or to the other one. */
function BackLink({ back, children, labelled }: { back: ReturnType<typeof useBack>; children: ReactNode; labelled?: boolean }) {
  const label = labelled ? back.label : undefined
  return back.app === currentApp() ? (
    <Link to={back.path} aria-label={label}>
      {children}
    </Link>
  ) : (
    <a href={appUrl(back.app, back.path)} aria-label={label}>
      {children}
    </a>
  )
}

function FailurePanel({ failure, folder, file }: { failure: Failure; folder?: FolderView; file?: FileView }) {
  const { t, i18n } = useTranslation()
  const back = useBack(folder)
  const download = useDownload(folder, file)
  const description =
    failure === 'tooLarge'
      ? t('file.tooLarge', {
          size: formatBytes(file?.size ?? 0, i18n.language),
          limit: formatBytes(MAX_OPEN_BYTES, i18n.language),
        })
      : failure === 'mediaTooLarge'
        ? t('file.mediaTooLarge', { size: formatBytes(file?.size ?? 0, i18n.language) })
        : t(`file.${failure}`)
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-6">
      <div className="max-w-md space-y-4 text-center">
        <h1 className="text-lg font-semibold">{t('file.failedTitle')}</h1>
        <p className="text-sm text-muted-foreground">{description}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="outline" asChild>
            <BackLink back={back}>
              <ArrowLeft /> {back.app === 'office' ? t('file.backToOffice') : t('file.backToDrive')}
            </BackLink>
          </Button>
          {failure === 'tooLarge' || failure === 'mediaTooLarge' ? (
            <Button onClick={() => void download()}>
              <Download /> {t('file.actions.download')}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}

function Workspace({
  folder,
  file,
  name,
  opened,
  doc,
  readOnly,
  liveBlocked,
  unsentEdits,
  notice,
  mayShare,
  sharedBy,
  mayRename,
  onRestored,
  onOutdated,
}: {
  folder: FolderView
  file: FileView
  name: string
  opened: Opened
  doc: OpenDocument
  /** A view-only share: editors open read-only, nothing is saved. */
  readOnly: boolean
  /** This network blocks live editing: say so above the document. */
  liveBlocked: boolean
  /** …and edits made here are still waiting to be sent. */
  unsentEdits: boolean
  /** Why an editor opened read-only when that is not its share. */
  notice: string | null
  /** Whether this account may share the file from here. */
  mayShare: boolean
  /** Someone else's file: who shared it with this account, and whose it is. */
  sharedBy: { sharer: string; owner: string } | null
  mayRename: boolean
  onRestored: (bytes: Uint8Array, base: SessionBase) => void
  /** The office session's base is another version: reopen from it. */
  /** `unsavedDrawing`: the whiteboard had changes not saved yet. */
  onOutdated: (base?: SessionBase, reset?: boolean, unsavedDrawing?: boolean) => void
}) {
  const { t } = useTranslation()
  const source = useDriveSource()
  const store = useDocumentStore()
  const back = useBack(folder)
  const download = useDownload(folder, file)
  const rename = source.useRenameFile()
  const [renaming, setRenaming] = useState(false)
  const [sharing, setSharing] = useState(false)
  const officeRef = useRef<OfficeEditorHandle | null>(null)
  const whiteboardRef = useRef<WhiteboardEditorHandle | null>(null)
  // OnlyOffice runs in a frame and reports its own Ctrl+S; WholeFileActions
  // owns saving and fills this in.
  const saveShortcut = useRef<(() => void) | null>(null)
  const wholeFile: EditorKind | null =
    opened.kind === 'office' || opened.kind === 'whiteboard' ? opened.kind : null
  const { FileHeaderBanner, ShareDialog } = source
  // Office is told who is editing (a public link's page has nobody); the
  // other editors read it from the session source.
  const session = useSessionSource()
  const { name: presenceName, color: presenceColor } = session.usePresence()
  const presence = useMemo(
    () => ({ accountId: session.accountId, name: presenceName, color: presenceColor }),
    [session.accountId, presenceName, presenceColor],
  )
  // Office's frames, through the store (the note and whiteboard editors ask it themselves).
  const officeCollab = useMemo(() => (opened.kind === 'office' ? store.crypto(doc) : null), [opened.kind, store, doc])

  const editor = (() => {
    const common = { fileId: file.id, filename: name }
    switch (opened.kind) {
      case 'text':
        return (
          <TextCollabEditor
            {...common}
            doc={doc}
            initialContent={opened.initialText}
            readOnly={readOnly}
          />
        )
      case 'office':
        return (
          <OfficeEditor
            ref={officeRef}
            {...common}
            collab={officeCollab}
            presence={presence}
            officeOrigin={store.officeOrigin ?? ''}
            initialBytes={opened.bytes}
            base={opened.base}
            resetBase={opened.resetBase}
            onOutdated={onOutdated}
            onSaveShortcut={() => saveShortcut.current?.()}
            readOnly={readOnly}
          />
        )
      case 'whiteboard':
        return (
          <WhiteboardEditor
            ref={whiteboardRef}
            {...common}
            doc={doc}
            initialBytes={opened.bytes}
            base={opened.base}
            resetBase={opened.resetBase}
            readOnly={readOnly}
            onOutdated={(base, reset) => onOutdated(base, reset, whiteboardRef.current?.hasUnsavedChanges() ?? false)}
          />
        )
      case 'viewer': {
        const viewer = chooseViewer(name)
        return viewer ? <viewer.Component filename={name} blobUrl={opened.blobUrl} mimeType={opened.mimeType} /> : null
      }
      case 'none':
        return <NoPreview onDownload={() => void download()} />
    }
  })()

  return (
    <div className="flex h-svh flex-col overflow-hidden bg-background">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background/95 px-2 sm:px-3">
        <Button variant="ghost" size="icon" asChild>
          <BackLink back={back} labelled>
            <ArrowLeft />
          </BackLink>
        </Button>
        <KutupLogo size={22} className="hidden shrink-0 sm:block" />
        {mayRename ? (
          <button
            type="button"
            onClick={() => setRenaming(true)}
            title={t('file.actions.rename')}
            className="min-w-0 truncate rounded px-1.5 py-1 text-sm font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {name}
          </button>
        ) : (
          <span className="min-w-0 truncate px-1.5 text-sm font-medium">{name}</span>
        )}
        {sharedBy ? (
          <>
            <SharedBy sharer={sharedBy.sharer} owner={sharedBy.owner} />
            {FileHeaderBanner ? <FileHeaderBanner folder={folder} file={file} place="title" /> : null}
          </>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {notice ? (
            <span className="hidden rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground sm:inline" title={notice}>
              {notice}
            </span>
          ) : null}
          {wholeFile && readOnly ? (
            <ViewOnlyActions doc={doc} />
          ) : wholeFile ? (
            <WholeFileActions
              doc={doc}
              kind={wholeFile}
              saveShortcut={saveShortcut}
              getBytes={async () =>
                wholeFile === 'office' ? { bytes: (await officeRef.current!.save()).bytes } : whiteboardRef.current!.save()
              }
              officePdf={
                wholeFile === 'office'
                  ? () => officeRef.current?.thumbnailPdf() ?? Promise.reject(new Error('editor closed'))
                  : undefined
              }
              isSpreadsheet={extensionOf(name) === 'xlsx'}
              logPosition={wholeFile === 'office' ? () => officeRef.current?.logPosition() ?? null : undefined}
              onRestored={onRestored}
            />
          ) : null}
          {opened.kind === 'office' ? <EditorNotice /> : null}
          {mayShare ? (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSharing(true)}
              title={t('file.actions.share')}
              aria-label={t('file.actions.share')}
            >
              <UserPlus />
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => void download()}
            title={t('file.actions.download')}
            aria-label={t('file.actions.download')}
          >
            <Download />
          </Button>
          <div className="hidden sm:block">
            <ThemeToggle onChrome={false} />
          </div>
        </div>
      </header>
      {/* Who shared it may not be who the server says (Kutup: docs/plans/drive-identity-pins.md). */}
      {sharedBy && FileHeaderBanner ? <FileHeaderBanner folder={folder} file={file} place="below" /> : null}
      {liveBlocked && (wholeFile || opened.kind === 'text') ? (
        <div role="status" data-testid="editor-live-blocked" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted/60 px-3 py-2 text-sm">
          <WifiOff className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1">
            <span className="font-medium">{t('file.liveBlocked')}</span>{' '}
            <span className="text-muted-foreground">{t(unsentEdits ? 'file.liveBlockedUnsent' : 'file.liveBlockedBody')}</span>
          </p>
          <Button size="sm" variant="outline" onClick={() => void download()}>
            <Download />
            {t('file.actions.download')}
          </Button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <Suspense fallback={<LoadingPanel label={t('file.opening')} />}>{editor}</Suspense>
      </div>
      <NameDialog
        nameTaken={source.isNameTaken}
        open={renaming}
        title={t('file.rename.title')}
        initial={name}
        submit={t('file.rename.submit')}
        pending={rename.isPending}
        error={rename.error}
        onClose={() => (setRenaming(false), rename.reset())}
        onSubmit={(next) => rename.mutate({ folder, file, name: next }, { onSuccess: () => setRenaming(false) })}
      />
      <ShareDialog open={sharing && mayShare} onOpenChange={setSharing} target={mayShare ? { folder, file } : null} />
    </div>
  )
}

/** Who shared the file (by their name once they gave it), beside its name. */
function SharedBy({ sharer, owner }: { sharer: string; owner: string }) {
  const { t } = useTranslation()
  const source = useDriveSource()
  const sharerName = source.usePersonName(sharer)
  const ownerName = source.usePersonName(owner)
  return (
    <span
      data-testid="file-shared-by"
      className="hidden min-w-0 truncate text-xs text-muted-foreground md:inline"
      title={sharer !== owner ? t('file.sharedByOwner', { sharer: sharerName, owner: ownerName }) : sharer}
    >
      {t('file.sharedBy', { name: sharerName })}
    </span>
  )
}

function NoPreview({ onDownload }: { onDownload: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-sm space-y-3 text-center">
        <p className="font-medium">{t('file.noPreviewTitle')}</p>
        <p className="text-sm text-muted-foreground">{t('file.noPreview')}</p>
        <Button onClick={onDownload}>
          <Download /> {t('file.actions.download')}
        </Button>
      </div>
    </div>
  )
}

/**
 * Save, Save version and History for the editors that save the whole file.
 * (The text editor carries its own, driven by its Yjs snapshots.)
 */
function WholeFileActions({
  doc,
  kind,
  saveShortcut,
  getBytes,
  officePdf,
  isSpreadsheet = false,
  logPosition,
  onRestored,
}: {
  doc: OpenDocument
  kind: EditorKind
  saveShortcut: MutableRefObject<(() => void) | null>
  /** The content to store, and (whiteboards) whom to tell whether it was stored. */
  getBytes: () => Promise<{ bytes: Uint8Array; settle?: (stored: boolean) => void }>
  /** Office only: the document laid out as a PDF, for its thumbnail. */
  officePdf?: () => Promise<Uint8Array>
  /** Its thumbnail is cropped to the used cells. */
  isSpreadsheet?: boolean
  /** Office only: where the editor is in the collaboration log. */
  logPosition?: () => LogPosition | null
  onRestored: (bytes: Uint8Array, base: SessionBase) => void
}) {
  const { t } = useTranslation()
  const store = useDocumentStore()
  const source = useDriveSource()
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const [naming, setNaming] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [restoring, setRestoring] = useState<string | null>(null)
  // The save under way: one at a time.
  const savingRef = useRef<Promise<boolean> | null>(null)
  const waitingRef = useRef(false)
  // Saves stored here, so an open history shows them.
  const [saves, setSaves] = useState(0)
  // What the last save stored, so saving unchanged content stores nothing
  // (and naming it names that version, as CryptPad's snapshots do).
  const lastSaved = useRef<{ digest: string; versionId: string } | null>(null)

  const saveOnce = useCallback(
    async (opts: { label?: string; keepForever?: boolean; quiet?: boolean } = {}) => {
      setSaving(true)
      let settle: ((stored: boolean) => void) | undefined
      try {
        // Read before the bytes: every edit up to here is in them (one that
        // lands in between is in them too, and replays harmlessly on top).
        const position = logPosition?.() ?? null
        const content = await getBytes()
        settle = content.settle
        const { bytes } = content
        const digest = await sha256(bytes)
        const previous = lastSaved.current
        if (previous && previous.digest === digest) {
          // Stored already, by the save that produced it.
          settle?.(true)
          if (opts.label) {
            await store.labelVersion(doc, previous.versionId, {
              label: opts.label,
              keepForever: Boolean(opts.keepForever),
            })
            setSaves((n) => n + 1)
          }
          if (!opts.quiet) {
            setJustSaved(true)
            setTimeout(() => setJustSaved(false), 1500)
          }
          return true
        }
        const { id: versionId } = await store.saveFile(doc, bytes, { label: opts.label, keepForever: opts.keepForever, position })
        settle?.(true)
        // What shows the file (its size and content) reads it again.
        store.saved(doc)
        lastSaved.current = { digest, versionId }
        setSaves((n) => n + 1)
        if (kind === 'whiteboard') store.storeThumbnails(doc, versionId, () => drawWhiteboard(bytes))
        if (kind === 'office' && officePdf) store.storeThumbnails(doc, versionId, () => drawOffice(officePdf, isSpreadsheet))
        if (!opts.quiet) {
          setJustSaved(true)
          setTimeout(() => setJustSaved(false), 1500)
        }
        return true
      } catch (error) {
        settle?.(false)
        if (!opts.quiet) toast.error(store.isQuotaExceeded(error) ? t('editor.quotaSave') : t('common.tryAgain'))
        return false
      } finally {
        setSaving(false)
      }
    },
    [getBytes, doc, store, kind, officePdf, isSpreadsheet, logPosition, t],
  )

  // A save someone asked for follows the one under way instead of being
  // dropped (it holds what was drawn since); plain ones waiting are one.
  const save = useCallback(
    async (opts: { label?: string; keepForever?: boolean; quiet?: boolean } = {}) => {
      const plain = !opts.label
      if (savingRef.current && plain) {
        if (opts.quiet || waitingRef.current) return false
        waitingRef.current = true
      }
      while (savingRef.current) await savingRef.current
      if (plain) waitingRef.current = false
      const run = saveOnce(opts)
      savingRef.current = run
      try {
        return await run
      } finally {
        savingRef.current = null
      }
    },
    [saveOnce],
  )

  // Ctrl/Cmd+S anywhere on the page. OnlyOffice runs in a frame and forwards
  // its own Ctrl+S; the whiteboard is a plain React canvas.
  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(() => {
    saveShortcut.current = () => void saveRef.current()
    return () => {
      saveShortcut.current = null
    }
  }, [saveShortcut])
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void saveRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  async function restore(versionId: string, choice: RestoreChoice) {
    const id = toast.loading(t('file.restoring'))
    try {
      // A version opens as it was stored.
      const old = (await store.loadAt(doc, versionId)).bytes
      const time = new Date().toLocaleString()
      if (choice === 'save-and-restore') {
        // Nothing is replaced unless what is here now was saved first.
        if (!(await save({ label: t('editor.preRestoreLabel', { time }), quiet: true }))) throw new Error('not saved, so not restored')
      }
      // Restoring appends: the old content becomes the newest version, and
      // the log so far (edits to what it replaces) is behind it.
      const position = logPosition?.() ?? null
      const restored = await store.saveFile(doc, old, { label: t('editor.restoredLabel', { time }), position })
      store.saved(doc)
      setSaves((n) => n + 1)
      toast.success(t('editor.restored'), { id })
      onRestored(old, { versionId: restored.id, seq: restored.seqAtSnapshot })
    } catch (error) {
      toast.error(store.isQuotaExceeded(error) ? t('editor.quotaSave') : t('editor.restoreFailed'), { id })
    }
  }

  const [color, changeColor] = useCursorColor()

  return (
    <>
      {/* Excalidraw colours peers by its own hash of their id and ignores
          the colour we pass, so the picker only means something in office. */}
      {kind === 'office' ? <CursorColorPicker color={color} onChange={changeColor} /> : null}
      <Button size="sm" variant="outline" disabled={saving} onClick={() => void save()} title={t('editor.saveHint')}>
        {justSaved ? <Check className="text-primary" /> : <Save />}
        <span className="hidden md:inline">
          {saving ? t('editor.saving') : justSaved ? t('editor.saved') : t('editor.save')}
        </span>
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={saving}
        onClick={() => setNaming(true)}
        title={t('editor.saveVersionHint')}
        className="hidden sm:inline-flex"
      >
        <BookmarkPlus />
        <span className="hidden md:inline">{t('editor.saveVersion')}</span>
      </Button>
      <Button
        size="sm"
        variant={historyOpen ? 'default' : 'outline'}
        onClick={() => setHistoryOpen((v) => !v)}
        aria-pressed={historyOpen}
        title={t('editor.historyTitle')}
      >
        <History />
        <span className="hidden md:inline">{t('editor.history')}</span>
      </Button>

      {historyOpen ? (
        <HistoryDrawer onClose={() => setHistoryOpen(false)}>
          <VersionHistoryPanel doc={doc} onRestore={setRestoring} saves={saves} />
        </HistoryDrawer>
      ) : null}

      <NameDialog
        nameTaken={source.isNameTaken}
        open={naming}
        title={t('editor.nameVersion.title')}
        description={t('editor.nameVersion.description')}
        initial=""
        submit={t('editor.saveVersion')}
        pending={saving}
        error={null}
        onClose={() => setNaming(false)}
        onSubmit={(label) => {
          void save({ label, keepForever: true }).then((saved) => saved && setNaming(false))
        }}
      />
      <RestoreConfirmDialog
        open={restoring !== null}
        onCancel={() => setRestoring(null)}
        onChoose={(choice) => {
          const versionId = restoring
          setRestoring(null)
          if (versionId) void restore(versionId, choice)
        }}
      />
    </>
  )
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await hash(bytes)
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** A saved whiteboard's thumbnails, drawn from the scene that was saved (null: nothing to draw). */
async function drawWhiteboard(bytes: Uint8Array): Promise<MadeThumbnails | null> {
  const png = await exportScene(new TextDecoder().decode(bytes))
  return png ? thumbnailsOfDrawing(png) : null
}

/**
 * A saved office document's thumbnails: OnlyOffice lays it out as a PDF in
 * its sandbox (print → x2t), and page one is drawn here with PDF.js.
 */
async function drawOffice(pdf: () => Promise<Uint8Array>, trim: boolean): Promise<MadeThumbnails | null> {
  const bytes = await pdf()
  // Printed with gridlines: its top-left corner, at a size cells can be read.
  const png = await renderPdfFirstPageV1(bytes.slice().buffer, THUMBNAIL_MAX_SIDE.lg, undefined, trim ? { trim: 'corner' } : {})
  return png ? thumbnailsOfPicture(png, true) : null
}

/**
 * What a viewer gets instead of Save: a note that the file is view-only,
 * and the history to look through.
 */
function ViewOnlyActions({ doc }: { doc: OpenDocument }) {
  const { t } = useTranslation()
  const [historyOpen, setHistoryOpen] = useState(false)
  return (
    <>
      <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
        <Eye className="size-3.5" aria-hidden /> {t('editor.viewOnly')}
      </span>
      <Button
        size="sm"
        variant={historyOpen ? 'default' : 'outline'}
        onClick={() => setHistoryOpen((v) => !v)}
        aria-pressed={historyOpen}
        title={t('editor.historyTitle')}
      >
        <History />
        <span className="hidden md:inline">{t('editor.history')}</span>
      </Button>
      {historyOpen ? (
        <HistoryDrawer onClose={() => setHistoryOpen(false)}>
          <VersionHistoryPanel doc={doc} readOnly />
        </HistoryDrawer>
      ) : null}
    </>
  )
}

/** The version list, over the editor's right edge below the header. */
function HistoryDrawer({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <aside className="fixed bottom-0 right-0 top-12 z-30 flex w-full max-w-[360px] flex-col border-l border-border bg-card shadow-lg">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
        <h2 className="text-sm font-semibold">{t('editor.historyTitle')}</h2>
        <Button size="icon" variant="ghost" onClick={onClose} aria-label={t('editor.closeHistory')}>
          <X />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
    </aside>
  )
}
