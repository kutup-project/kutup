import { BookImage, MapPin } from 'lucide-react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router-dom'
import { useAlbums } from '../albums/albums'
import { useLibraryContext } from '../library/libraryContext'
import { outOfSight } from '../library/visibility'
import { placesMatching, photosInPlace } from '../places/savedPlaces'
import { newestFirst } from '../library/timeline'
import { PhotoGrid } from '../timeline/PhotoGrid'
import { fold, queryWords, searchPhotos } from './photoSearch'

/**
 * `/search?q=`: the library's photos holding every word asked (name,
 * caption, camera, kind, when taken), and above them the albums whose name
 * does, as Ente's search suggests albums. Your saved places whose name
 * does are suggested too, and their photos found (docs/plans/photos-saved-places.md).
 * Hidden photos and albums, and the photos of hidden albums, stay out of it.
 */
export function SearchPage() {
  const { t, i18n } = useTranslation()
  const [params] = useSearchParams()
  const query = params.get('q') ?? ''
  const library = useLibraryContext()
  const { photos, marks } = library
  const albums = useAlbums()
  const placesFound = useMemo(() => placesMatching(marks.savedPlaces, query), [marks.savedPlaces, query])
  const found = useMemo(() => {
    const visible = photos.filter((p) => !outOfSight(p, marks, library))
    const byWords = searchPhotos(visible, query, i18n.language)
    if (!placesFound.length) return byWords
    // A place found brings its photos, each once.
    const all = new Map(byWords.map((p) => [p.id, p]))
    for (const place of placesFound) for (const p of photosInPlace(visible, place)) all.set(p.id, p)
    return newestFirst([...all.values()])
  }, [photos, marks, library, query, i18n.language, placesFound])
  const words = queryWords(query)
  const albumsFound = words.length && marks.known
    ? (albums.data ?? []).filter((album) => !marks.hiddenAlbums.has(album.id) && words.every((word) => fold(album.name).includes(word)))
    : []
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {albumsFound.length ? (
        <ul className="flex flex-wrap gap-2 px-4 pt-4" aria-label={t('search.albums')} data-testid="photos-search-albums">
          {albumsFound.map((album) => (
            <li key={album.id}>
              <Link to={`/albums/${album.id}`} className="flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm hover:bg-accent">
                <BookImage className="size-4 text-muted-foreground" aria-hidden />
                {album.name}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {placesFound.length ? (
        <ul className="flex flex-wrap gap-2 px-4 pt-4" aria-label={t('search.places')} data-testid="photos-search-places">
          {placesFound.map((place) => (
            <li key={place.id}>
              <Link to={`/places/saved/${place.id}`} className="flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm hover:bg-accent">
                <MapPin className="size-4 text-muted-foreground" aria-hidden />
                {place.name}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <PhotoGrid
        photos={found}
        title={t('search.title', { query })}
        empty={{ title: t('search.noneTitle'), description: t('search.noneDescription') }}
      />
    </div>
  )
}
