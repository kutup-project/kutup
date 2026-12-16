import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { AlbumCard } from '../albums/AlbumsPage'
import { useAlbums } from '../albums/albums'
import { sortAlbums } from '../albums/order'
import { PhotoGrid } from '../timeline/PhotoGrid'
import { useLibraryContext } from './libraryContext'
import { outOfSight } from './visibility'

/** Your favourites (those out of sight, hidden or in a hidden album, stay out). */
export function FavouritesPage() {
  const { t } = useTranslation()
  const library = useLibraryContext()
  const { photos, marks } = library
  const shown = useMemo(
    () => photos.filter((p) => marks.favourites.has(p.id) && !outOfSight(p, marks, library)),
    [photos, marks, library],
  )
  return <PhotoGrid photos={shown} title={t('favourites.title')} empty={{ title: t('favourites.emptyTitle'), description: t('favourites.emptyDescription') }} />
}

/** The albums of one of your album marks, as cards above a page's photos (docs/plans/photos-album-marks.md). */
function MarkedAlbums({ ids, label, testId }: { ids: ReadonlySet<string>; label: string; testId: string }) {
  const { i18n } = useTranslation()
  const { marks } = useLibraryContext()
  const albums = useAlbums()
  const shown = sortAlbums((albums.data ?? []).filter((a) => ids.has(a.id)), marks.albumSort, i18n.language)
  if (shown.length === 0) return null
  return (
    <section aria-label={label} data-testid={testId}>
      <h2 className="mb-2 text-sm font-medium text-muted-foreground">{label}</h2>
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {shown.map((album) => (
          <AlbumCard key={album.id} album={album} />
        ))}
      </div>
    </section>
  )
}

/** Photos kept but out of the timeline and Places, and above them your archived albums. */
export function ArchivePage() {
  const { t } = useTranslation()
  const library = useLibraryContext()
  const { photos, marks } = library
  const shown = useMemo(
    () => photos.filter((p) => marks.archived.has(p.id) && !outOfSight(p, marks, library)),
    [photos, marks, library],
  )
  const albums = <MarkedAlbums ids={marks.archivedAlbums} label={t('archive.albums')} testId="archive-albums" />
  return (
    <PhotoGrid
      photos={shown}
      title={t('archive.title')}
      filters={marks.archivedAlbums.size ? albums : null}
      empty={marks.archivedAlbums.size ? { title: t('archive.noPhotosTitle'), description: t('archive.noPhotos') } : { title: t('archive.emptyTitle'), description: t('archive.emptyDescription') }}
    />
  )
}

/** Photos out of sight everywhere but here, and above them your hidden albums. */
export function HiddenPage() {
  const { t } = useTranslation()
  const { photos, marks } = useLibraryContext()
  const shown = useMemo(() => photos.filter((p) => marks.hidden.has(p.id)), [photos, marks.hidden])
  const albums = <MarkedAlbums ids={marks.hiddenAlbums} label={t('hidden.albums')} testId="hidden-albums" />
  return (
    <PhotoGrid
      photos={shown}
      title={t('hidden.title')}
      dropToUpload={false}
      filters={marks.hiddenAlbums.size ? albums : null}
      empty={marks.hiddenAlbums.size ? { title: t('hidden.noPhotosTitle'), description: t('hidden.noPhotos') } : { title: t('hidden.emptyTitle'), description: t('hidden.emptyDescription') }}
    />
  )
}
