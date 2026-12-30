import { ArrowDownUp, BookImage, Link2, Pin, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import type { AlbumSort } from '@kutup/crypto/photosLibrary'
import { useSharedByMeRows } from '@kutup/drive-core/sharedByMe'
import { ShareInvitations } from '@kutup/drive-ui/ShareInvitations'
import { cn } from '@kutup/ui/lib/cn'
import { Button } from '@kutup/ui/components/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@kutup/ui/components/dropdown-menu'
import { PageBody, PageHeader } from '@kutup/ui/components/page'
import { EmptyState } from '@kutup/ui/components/states'
import { GridSkeleton } from '@kutup/ui/components/skeleton'
import { useLibraryContext } from '../library/libraryContext'
import { MarksFailed } from '../library/MarksFailed'
import { useThumbnail } from '../timeline/useThumbnail'
import type { Photo } from '../library/library'
import { AcceptAlbumInviteDialog } from './AcceptAlbumInviteDialog'
import { NameAlbumDialog } from './NameAlbumDialog'
import { AlbumGone, useAlbumItems, useAlbums, useCreateAlbum, type Album } from './albums'
import { ALBUM_FILTERS, coverOf, filterAlbums, listedAlbums, sortAlbums, type AlbumFilter } from './order'

const SORTS: { sort: AlbumSort; label: string }[] = [
  { sort: 'updated', label: 'albums.sortUpdated' },
  { sort: 'name', label: 'albums.sortName' },
  { sort: 'newest', label: 'albums.sortNewest' },
  { sort: 'oldest', label: 'albums.sortOldest' },
]

function Cover({ photo }: { photo: Photo }) {
  const url = useThumbnail(photo.file, 'sm', photo.folder)
  return url ? <img src={url} alt="" className="size-full object-cover transition-transform group-hover:scale-[1.03]" draggable={false} /> : null
}

/** An album's card: its cover, name, owner when shared with you, and count; a pin when pinned. */
export function AlbumCard({ album, pinned = false }: { album: Album; pinned?: boolean }) {
  const { t } = useTranslation()
  const { index, photos } = useLibraryContext()
  const items = useAlbumItems(album, index, photos)
  const cover = coverOf(album.record, items.data ?? [])
  return (
    <Link
      to={`/albums/${album.id}`}
      data-testid="album-card"
      data-cover={cover?.file.name}
      className="group block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex aspect-square items-center justify-center overflow-hidden rounded-lg bg-muted">
        {cover ? <Cover key={cover.id} photo={cover} /> : <BookImage className="size-10 text-muted-foreground/60" aria-hidden />}
      </div>
      <p className="mt-2 flex items-center gap-1 text-sm font-medium">
        {pinned ? <Pin className="size-3.5 shrink-0 text-muted-foreground" aria-label={t('albums.pinned')} data-testid="album-pinned" /> : null}
        <span className="truncate">{album.name}</span>
      </p>
      {album.ownerAccount ? <p className="truncate text-xs text-muted-foreground">{t('albums.sharedBy', { owner: album.ownerAccount })}</p> : null}
      {/* What it shows: a live photo is one, though it is two files. */}
      <p className="text-xs text-muted-foreground">
        {items.error instanceof AlbumGone ? t('albums.goneShort') : t('albums.itemCount', { count: items.data?.length ?? album.itemCount })}
      </p>
    </Link>
  )
}

/** Your albums: each a view of photos, which stay where they are in Drive. */
export function AlbumsPage() {
  const { t, i18n } = useTranslation()
  const albums = useAlbums()
  const { marks } = useLibraryContext()
  const create = useCreateAlbum()
  const [naming, setNaming] = useState(false)
  const [inviting, setInviting] = useState(false)
  // Proton's album tags, kept in the URL: all, yours, yours you share, others' shared with you.
  const [params, setParams] = useSearchParams()
  const filter: AlbumFilter = (ALBUM_FILTERS as readonly string[]).includes(params.get('show') ?? '') ? (params.get('show') as AlbumFilter) : 'all'
  const sharedRows = useSharedByMeRows()
  const shared = useMemo(
    () => new Set((sharedRows.data ?? []).filter((r) => !r.fileId && r.people + r.otherServers + r.links > 0).map((r) => r.collectionId)),
    [sharedRows.data],
  )
  const listed = useMemo(() => listedAlbums(albums.data ?? [], marks.archivedAlbums, marks.hiddenAlbums), [albums.data, marks.archivedAlbums, marks.hiddenAlbums])
  // Which albums are hidden can't be told: none is named.
  if (marks.error && !marks.known) return <MarksFailed />
  if (albums.isPending || !marks.known) return <GridSkeleton label={t('albums.loading')} count={8} className="grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4" />
  return (
    <PageBody className="px-4 py-6 md:px-8 md:py-8">
      <PageHeader
        title={t('albums.title')}
        description={t('albums.description')}
        actions={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" data-testid="albums-sort">
                  <ArrowDownUp /> {t('albums.sort')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuRadioGroup
                  value={marks.albumSort}
                  onValueChange={(value) => void marks.setAlbumSort(value as AlbumSort).catch(() => toast.error(t('albums.failed')))}
                >
                  {SORTS.map((s) => (
                    <DropdownMenuRadioItem key={s.sort} value={s.sort}>
                      {t(s.label)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button variant="outline" onClick={() => setInviting(true)}>
              <Link2 /> {t('albums.invite.open')}
            </Button>
            <Button onClick={() => setNaming(true)}>
              <Plus /> {t('albums.new')}
            </Button>
          </>
        }
      />
      <div className="-mx-4 mb-4 empty:hidden md:-mx-6">
        <ShareInvitations what="albums" />
      </div>
      {listed.length === 0 ? (
        (albums.data ?? []).length > 0 ? (
          // All of them archived or hidden: say where they are.
          <EmptyState title={t('albums.allMarkedTitle')} description={t('albums.allMarked')} />
        ) : (
          <EmptyState title={t('albums.emptyTitle')} description={t('albums.emptyDescription')} />
        )
      ) : (
        <>
        <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label={t('albums.filter.label')}>
          {ALBUM_FILTERS.map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() =>
                setParams(
                  (now) => {
                    const next = new URLSearchParams(now)
                    if (id === 'all') next.delete('show')
                    else next.set('show', id)
                    return next
                  },
                  { replace: true },
                )
              }
              className={cn('rounded-full border px-3 py-1 text-sm', filter === id ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent')}
              data-testid={`albums-filter-${id}`}
            >
              {t(`albums.filter.${id}`)} <span className="tabular-nums opacity-70">{filterAlbums(listed, id, shared).length}</span>
            </button>
          ))}
        </div>
        {filterAlbums(listed, filter, shared).length === 0 ? (
          <EmptyState title={t('albums.filter.noneTitle')} description={t(`albums.filter.none.${filter}`)} />
        ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {sortAlbums(filterAlbums(listed, filter, shared), marks.albumSort, i18n.language, marks.pinnedAlbums).map((album) => (
            <AlbumCard key={album.id} album={album} pinned={marks.pinnedAlbums.has(album.id)} />
          ))}
        </div>
        )}
        </>
      )}
      <AcceptAlbumInviteDialog open={inviting} onClose={() => setInviting(false)} />
      <NameAlbumDialog
        open={naming}
        title={t('albums.new')}
        initial=""
        pending={create.isPending}
        onClose={() => setNaming(false)}
        onSubmit={(name) => create.mutate({ name }, { onSuccess: () => setNaming(false) })}
      />
    </PageBody>
  )
}
