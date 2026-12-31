import { useQuery } from '@tanstack/react-query'
import { BookmarkPlus, ChevronRight, Download, ExternalLink, Eye, FolderOpen, Play } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { opensInOffice } from '@kutup/drive-source/editorKind'
import { PublicLinkPassword } from '@kutup/drive-ui/PublicLinkPassword'
import { PublicNotice } from '@kutup/drive-ui/PublicNotice'
import { usePublicSource } from '@kutup/drive-source/context'
import type { PublicFileView, PublicFolderView, PublicSource } from '@kutup/drive-source/public'
import { Alert } from '@kutup/ui/components/alert'
import { KutupLogo } from '@kutup/ui/components/brand'
import { Button } from '@kutup/ui/components/button'
import { LocaleToggle } from '@kutup/ui/components/locale-toggle'
import { EmptyState, LoadingPanel } from '@kutup/ui/components/states'
import { ThemeToggle } from '@kutup/ui/components/theme-toggle'
import { Explorer } from '../features/explorer/Explorer'
import { fileKind } from '@kutup/drive-source/kinds'
import { useExplorerPrefs } from '../features/explorer/prefs'
import { filterItems, itemKey, sortItems, type ExplorerItem } from '../features/explorer/sort'
import { Toolbar } from '../features/explorer/Toolbar'
import { publicViewOf } from './playable'
import { PublicPlayer } from './PublicPlayer'

/** A document opens in the source's document app (Kutup: Office, the link's key going along). */
function documentUrl(source: PublicSource, token: string, file: PublicFileView, folderId: string | null): string | null {
  return source.documentUrl && file.name && source.readable(file) && opensInOffice(file.name) ? source.documentUrl(token, file, folderId) : null
}

/**
 * A public link: a folder's files, and the folders below it when the link
 * includes them (`?folder=`), readable without an account. What it shows and
 * how its files are read come from the PublicSource (Kutup decrypts with the
 * key from the link; the server only ever served ciphertext).
 */
export function PublicSharePage() {
  const { t, i18n } = useTranslation()
  const { token = '' } = useParams()
  const source = usePublicSource()
  const location = useLocation()
  const navigate = useNavigate()
  const folderId = new URLSearchParams(location.search).get('folder')
  const [prefs, updatePrefs] = useExplorerPrefs()
  const [selection, setSelection] = useState<Set<string>>(new Set())
  // What the visitor opened; undefined until they open or close something.
  const [opened, setOpened] = useState<PublicFileView | null>()
  const [zipping, setZipping] = useState(false)
  // A protected link's password, once typed; each try is a new attempt.
  const [password, setPassword] = useState<{ value: string; attempt: number } | null>(null)
  const share = useQuery({
    queryKey: ['public-share', token, password?.attempt ?? 0, folderId],
    // The app origins first: a document's address on Office comes from them.
    queryFn: () => source.loadShare(token, password?.value, folderId),
    retry: false,
  })
  const files = useMemo(() => share.data?.files ?? [], [share.data])
  const byId = useMemo(() => new Map(files.map((f) => [f.row.id, f])), [files])
  const folders = share.data?.folders ?? []
  const inside = folders.filter((f) => f.parentId === (share.data?.folderId ?? null))
  const fileItems: ExplorerItem[] = files.map((f) => ({
    type: 'file',
    id: f.row.id,
    name: f.name ?? t('drive.encrypted'),
    kind: f.name ? fileKind(f.name, f.mimeType) : 'other',
    size: f.name ? f.size : null,
    modifiedAt: f.row.createdAt,
  }))
  const items: ExplorerItem[] = [
    ...inside.map((f): ExplorerItem => ({ type: 'folder', id: f.id, name: f.name, kind: 'folder', size: null, modifiedAt: f.createdAt })),
    ...fileItems,
  ]
  // The way back up: the folders above, from the shared one down.
  const trail: PublicFolderView[] = []
  for (let at = folders.find((f) => f.id === share.data?.folderId); at && !trail.includes(at); ) {
    trail.unshift(at)
    const above = at.parentId
    at = folders.find((f) => f.id === above)
  }

  /** The link's key stays in the address: the fragment goes along. */
  function openFolder(id: string | null) {
    setSelection(new Set())
    void navigate({ search: id ? `?folder=${encodeURIComponent(id)}` : '', hash: window.location.hash })
  }
  const shown = sortItems(filterItems(items, prefs.kinds), prefs.sort, i18n.language)
  const selected = shown.filter((i) => selection.has(itemKey(i)))
  const viewOf = (file: PublicFileView) => publicViewOf(source, file)
  // A link to one picture opens on it.
  const linked = share.data?.shareType === 'file' ? files[0] : undefined
  const playing = opened === undefined ? (linked && viewOf(linked) === 'picture' ? linked : null) : opened
  // The pictures, videos and songs here, in the list's order, to step through.
  const viewable = playing ? shown.flatMap((i) => (i.type === 'file' ? (byId.get(i.id) ?? []) : [])).filter((f) => viewOf(f)) : []
  const stepTo = (by: -1 | 1) => {
    const at = viewable.findIndex((f) => f.row.id === playing?.row.id)
    const next = at < 0 ? undefined : viewable[at + by]
    return next ? () => setOpened(next) : null
  }

  async function download(file: PublicFileView) {
    try {
      await source.download(token, file)
    } catch (error) {
      sayFailed(error)
    }
  }

  function sayFailed(error: unknown) {
    if (error instanceof DOMException && error.name === 'AbortError') return
    const why = source.downloadFailure(error)
    toast.error(why === 'zipTooLarge' ? t('drive.zipTooLarge') : why === 'fileTooLarge' ? t('drive.fileTooLargeForBrowser') : t('drive.downloadFailed'))
  }

  /** One file as itself; a folder, or several items, as a ZIP. */
  async function downloadItems(chosen: ExplorerItem[]) {
    if (zipping) return
    const chosenFiles = chosen.flatMap((i) => (i.type === 'file' ? (byId.get(i.id) ?? []) : []))
    const chosenFolders = chosen.flatMap((i) => (i.type === 'folder' ? (inside.find((f) => f.id === i.id) ?? []) : []))
    const [only] = chosenFiles
    if (only && chosen.length === 1) return download(only)
    const single = chosen.length === 1 ? chosenFolders[0] : trail.at(-1)
    const id = toast.loading(t('drive.zipping'))
    setZipping(true)
    try {
      const { result, skipped } = await source.downloadZip(
        token,
        { files: chosenFiles, folders: chosenFolders },
        single?.name ?? t('public.title'),
        (done, total) => toast.loading(t('drive.zipProgress', { done, total }), { id }),
      )
      if (skipped > 0) toast.warning(t('public.zipSkipped', { count: skipped }))
      else if (result === 'empty') toast.info(t('drive.zipEmpty'))
    } catch (error) {
      sayFailed(error)
    } finally {
      toast.dismiss(id)
      setZipping(false)
    }
  }

  /** To the person's own Drive, which asks before it keeps the link. */
  function save() {
    const to = share.data && source.save?.(token, share.data)
    if (to) void navigate(to)
    else toast.error(t('public.saveFailed'))
  }

  /** A document opens on Office, a picture, video or song here; anything else downloads. */
  function open(file: PublicFileView) {
    const url = documentUrl(source, token, file, share.data?.folderId ?? null)
    if (url) window.location.assign(url)
    else if (viewOf(file)) setOpened(file)
    else void download(file)
  }

  const failure = share.isError ? source.failure(share.error) : null
  const asksPassword = failure === 'passwordRequired' || failure === 'passwordWrong' || failure === 'passwordLocked'

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="flex h-14 items-center gap-3 border-b border-border px-4 md:px-6">
        <KutupLogo size={22} />
        <span className="font-display text-lg font-semibold">{t('public.title')}</span>
        <span className="ml-auto flex items-center gap-2">
          <LocaleToggle onChrome={false} />
          <ThemeToggle onChrome={false} />
        </span>
      </header>
      {share.isPending ? <LoadingPanel label={t('public.decrypting')} /> : null}
      {asksPassword ? (
        <PublicLinkPassword
          refusal={failure === 'passwordWrong' ? 'wrong' : failure === 'passwordLocked' ? 'locked' : null}
          retryAfter={source.retryAfter(share.error)}
          onSubmit={(value) => setPassword((last) => ({ value, attempt: (last?.attempt ?? 0) + 1 }))}
        />
      ) : failure ? (
        <div className="mx-auto w-full max-w-lg p-6">
          <Alert variant="error" title={t(`public.failure.${failure}.title`)}>
            {t(`public.failure.${failure}.description`)}
          </Alert>
        </div>
      ) : null}
      {share.data ? (
        <>
          <PublicNotice owner={share.data.ownerAccount} token={token} report={source.report} />
          <div className="flex min-h-12 flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 md:px-6">
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">{t(inside.length > 0 ? 'public.itemsDescription' : 'public.description', { count: items.length })}</p>
            {shown.length > 0 ? (
              <Button size="sm" variant="outline" disabled={zipping} onClick={() => void downloadItems(selected.length > 0 ? selected : shown)} data-testid="public-download">
                <Download />
                {selected.length > 0 ? t('public.downloadSelected', { count: selected.length }) : t(shown.length > 1 || inside.length > 0 ? 'public.downloadAll' : 'drive.actions.download')}
              </Button>
            ) : null}
            {source.save ? (
              <Button size="sm" variant="outline" onClick={save} data-testid="public-save">
                <BookmarkPlus />
                {t('public.save')}
              </Button>
            ) : null}
            <Toolbar prefs={prefs} update={updatePrefs} />
          </div>
          {trail.length > 0 ? (
            <nav aria-label={t('public.path')} className="flex flex-wrap items-center gap-1 px-3 py-2 text-sm md:px-6" data-testid="public-path">
              <Button variant="ghost" size="sm" onClick={() => openFolder(null)}>{t('public.top')}</Button>
              {trail.map((f, n) => (
                <span key={f.id} className="flex min-w-0 items-center gap-1">
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  {n === trail.length - 1 ? (
                    <span aria-current="page" className="truncate px-2 font-medium">{f.name}</span>
                  ) : (
                    <Button variant="ghost" size="sm" onClick={() => openFolder(f.id)}>{f.name}</Button>
                  )}
                </span>
              ))}
            </nav>
          ) : null}
          {shown.length === 0 ? (
            <EmptyState title={t('public.emptyTitle')} description={t('public.emptyDescription')} />
          ) : (
            <Explorer
              items={shown}
              view={prefs.view}
              sort={prefs.sort}
              onSortField={(field) =>
                updatePrefs(field === prefs.sort.field ? { dir: prefs.sort.dir === 'asc' ? 'desc' : 'asc' } : { field })
              }
              selection={selection}
              onSelectionChange={setSelection}
              onOpen={(item) => {
                if (item.type === 'folder') return openFolder(item.id)
                const f = byId.get(item.id)
                if (f) open(f)
              }}
              actionsFor={(item) => {
                if (item.type === 'folder')
                  return [
                    { id: 'open', label: t('drive.actions.open'), icon: <FolderOpen />, onSelect: () => openFolder(item.id) },
                    { id: 'download', label: t('drive.actions.download'), icon: <Download />, onSelect: () => void downloadItems([item]) },
                  ]
                const f = byId.get(item.id)
                if (!f || !source.readable(f)) return []
                const url = documentUrl(source, token, f, share.data?.folderId ?? null)
                return [
                  ...(url ? [{ id: 'open', label: t('drive.actions.open'), icon: <ExternalLink />, onSelect: () => window.location.assign(url) }] : []),
                  ...(viewOf(f) === 'plays' ? [{ id: 'play', label: t('public.player.play'), icon: <Play />, onSelect: () => setOpened(f) }] : []),
                  ...(viewOf(f) === 'picture' ? [{ id: 'view', label: t('public.player.view'), icon: <Eye />, onSelect: () => setOpened(f) }] : []),
                  { id: 'download', label: t('drive.actions.download'), icon: <Download />, onSelect: () => void download(f) },
                ]
              }}
            />
          )}
        </>
      ) : null}
      {playing ? (
        <PublicPlayer
          token={token}
          file={playing}
          onClose={() => setOpened(null)}
          onDownload={() => void download(playing)}
          onStep={{ previous: stepTo(-1), next: stepTo(1) }}
        />
      ) : null}
      <p className="mt-auto px-6 py-4 text-center text-xs text-muted-foreground">{t('public.footer')}</p>
    </div>
  )
}
