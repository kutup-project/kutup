import { ArrowLeft, BookmarkPlus, MapPin, MapPinned, Pencil, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import type { SavedPlace } from '@kutup/crypto/photosLibrary'
import { thumbnailUrl } from '@kutup/drive-core/thumbnails'
import { clusterPoints, type Cluster } from '@kutup/map/cluster'
import { useMapConfig } from '@kutup/map/config'
import { useMapSource } from '@kutup/map/source'
import { maplibregl, useKutupMap } from '@kutup/map/useKutupMap'
import { Button } from '@kutup/ui/components/button'
import { ConfirmDestructive } from '@kutup/ui/components/confirm-destructive'
import { EmptyState } from '@kutup/ui/components/states'
import { GridSkeleton } from '@kutup/ui/components/skeleton'
import { formatDay } from '../library/format'
import type { Photo } from '../library/library'
import { useLibraryContext } from '../library/libraryContext'
import { MarksFailed } from '../library/MarksFailed'
import { outOfTimeline } from '../library/visibility'
import { daysOf } from '../library/timeline'
import { useAlbumItems, useAlbums } from '../albums/albums'
import { useThumbnail } from '../timeline/useThumbnail'
import { PhotoViewer } from '../viewer/PhotoViewer'
import { SavePlaceDialog } from './SavePlaceDialog'
import { byName, photosInPlace } from './savedPlaces'

/** How close, in pixels, two markers may be before they become one. */
const MARKER_DISTANCE = 72

interface Located extends Photo {
  lat: number
  lon: number
}

/** A marker: the newest photo of its group, with how many there are. */
function markerElement(label: string, count: number): { root: HTMLButtonElement; image: HTMLImageElement } {
  // MapLibre positions the root with an inline `transform`, and CSS applies
  // `scale` on top of `transform`, so scaling the root would scale its map
  // offset too and throw the marker off its place. The hover grow lives on
  // an inner box instead.
  const root = document.createElement('button')
  root.type = 'button'
  root.className = 'group block cursor-pointer rounded-lg focus-visible:outline-none'
  root.setAttribute('aria-label', label)
  const box = document.createElement('span')
  box.className =
    'relative block size-14 overflow-hidden rounded-lg border-2 border-white bg-muted shadow-md transition-transform group-hover:scale-110 group-focus-visible:ring-2 group-focus-visible:ring-ring'
  const image = document.createElement('img')
  image.alt = ''
  image.draggable = false
  image.className = 'size-full object-cover'
  box.append(image)
  if (count > 1) {
    const badge = document.createElement('span')
    badge.className =
      'absolute right-0.5 top-0.5 min-w-5 rounded-full bg-primary px-1 text-center text-[11px] font-semibold leading-5 text-primary-foreground'
    badge.textContent = count > 999 ? '999+' : String(count)
    box.append(badge)
  }
  root.append(box)
  return { root, image }
}

function PanelTile({ photo, onOpen }: { photo: Photo; onOpen: (photo: Photo) => void }) {
  const url = useThumbnail(photo.file, 'sm', photo.folder)
  return (
    <button
      type="button"
      onClick={() => onOpen(photo)}
      aria-label={photo.file.name ?? ''}
      className="aspect-square overflow-hidden bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {url ? <img src={url} alt="" className="size-full object-cover" draggable={false} /> : null}
    </button>
  )
}

/**
 * Where your photos were taken, as Ente shows it (docs/plans/photos.md,
 * "Places"): every photo in the library but the archived and hidden, on
 * their own or by their album.
 */
export function PlacesPage() {
  const { t, i18n } = useTranslation()
  const library = useLibraryContext()
  const { photos, marks, loading } = library
  const shown = useMemo(() => photos.filter((p) => !outOfTimeline(p, marks, library)), [photos, marks, library])
  const [savingAt, setSavingAt] = useState<{ lat: number; lon: number } | null>(null)
  // Your saved places (docs/plans/photos-saved-places.md), each with how many photos are in it.
  const places = useMemo(() => byName(marks.savedPlaces, i18n.language).map((place) => ({ place, count: photosInPlace(shown, place).length })), [marks.savedPlaces, shown, i18n.language])
  return (
    <>
      <PlacesMap
        photos={shown}
        loading={loading}
        onSaveHere={setSavingAt}
        heading={
          places.length ? (
            <ul className="flex flex-wrap gap-1.5" aria-label={t('savedPlaces.title')} data-testid="saved-places">
              {places.map(({ place, count }) => (
                <li key={place.id}>
                  <Link
                    to={`/places/saved/${place.id}`}
                    className="flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs hover:bg-accent"
                    data-testid="saved-place"
                  >
                    <MapPin className="size-3.5 text-muted-foreground" aria-hidden />
                    <span className="max-w-40 truncate">{place.name}</span>
                    <span className="tabular-nums text-muted-foreground">{count}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null
        }
      />
      {savingAt ? <SavePlaceDialog open onClose={() => setSavingAt(null)} centre={savingAt} /> : null}
    </>
  )
}

/**
 * One of your saved places: its photos on the map and in the panel, the
 * timeline's photos only (archived and hidden stay out); renamed, re-sized
 * or deleted here.
 */
export function SavedPlacePage() {
  const { t } = useTranslation()
  const { id } = useParams()
  const navigate = useNavigate()
  const library = useLibraryContext()
  const { photos, marks, loading } = library
  const place = marks.savedPlaces.find((p) => p.id === id)
  const shown = useMemo(
    () => (place ? photosInPlace(photos.filter((p) => !outOfTimeline(p, marks, library)), place) : []),
    [photos, marks, library, place],
  )
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [pending, setPending] = useState(false)
  if (marks.loading) return <GridSkeleton label={t('places.loading')} />
  if (!place) {
    return (
      <div className="px-4 py-6 md:px-8">
        <EmptyState
          title={t('savedPlaces.notFoundTitle')}
          description={t('savedPlaces.notFound')}
          action={
            <Button asChild variant="outline">
              <Link to="/places">{t('nav.places')}</Link>
            </Button>
          }
        />
      </div>
    )
  }
  const remove = async () => {
    setPending(true)
    try {
      await marks.removePlace(place.id)
      setDeleting(false)
      toast.success(t('savedPlaces.deleted', { name: place.name }))
      void navigate('/places', { replace: true })
    } catch {
      toast.error(t('savedPlaces.failed'))
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <PlacesMap
        key={place.id}
        photos={shown}
        loading={loading}
        focus={place}
        heading={
          <div className="space-y-1.5" data-testid="saved-place-page">
            <Link to="/places" className="flex min-w-0 items-center gap-1.5 text-sm font-medium hover:underline">
              <ArrowLeft className="size-4 shrink-0" aria-hidden />
              <span className="truncate" data-testid="saved-place-name">{place.name}</span>
            </Link>
            <p className="text-xs text-muted-foreground">{t('savedPlaces.within', { count: place.radiusKm })}</p>
            <div className="flex gap-1.5">
              <Button variant="outline" size="sm" onClick={() => setEditing(true)} data-testid="saved-place-edit">
                <Pencil /> {t('savedPlaces.edit')}
              </Button>
              <Button variant="outline" size="sm" onClick={() => setDeleting(true)} data-testid="saved-place-delete">
                <Trash2 /> {t('savedPlaces.delete')}
              </Button>
            </div>
          </div>
        }
      />
      <SavePlaceDialog open={editing} onClose={() => setEditing(false)} centre={place} place={place} />
      <ConfirmDestructive
        open={deleting}
        onOpenChange={setDeleting}
        title={t('savedPlaces.deleteTitle', { name: place.name })}
        description={t('savedPlaces.deleteDescription')}
        submit={t('savedPlaces.delete')}
        pending={pending}
        errorFallback={t('savedPlaces.failed')}
        onConfirm={() => void remove()}
      />
    </>
  )
}

/**
 * One album's photos on the map (Ente's album map): what its page shows,
 * the hidden left out, with the way back to the album.
 */
export function AlbumPlacesPage() {
  const { t } = useTranslation()
  const { id } = useParams()
  const { index, photos: library, marks, loading } = useLibraryContext()
  const albums = useAlbums()
  const album = albums.data?.find((a) => a.id === id)
  const items = useAlbumItems(album, index, library)
  const shown = useMemo(() => (items.data ?? []).filter((p) => !marks.hidden.has(p.id)), [items.data, marks.hidden])
  if (marks.error && !marks.known) return <MarksFailed />
  if (!marks.known || albums.isPending || (album && items.isPending)) return <GridSkeleton label={t('albums.loading')} />
  if (!album || items.isError) {
    return (
      <div className="px-4 py-6 md:px-8">
        <EmptyState
          title={t('albums.notFoundTitle')}
          description={t('albums.notFound')}
          action={
            <Button asChild variant="outline">
              <Link to="/albums">{t('albums.title')}</Link>
            </Button>
          }
        />
      </div>
    )
  }
  return (
    <PlacesMap
      photos={shown}
      loading={loading}
      heading={
        <Link
          to={`/albums/${album.id}`}
          className="flex min-w-0 items-center gap-1.5 text-sm font-medium hover:underline"
          data-testid="album-places-back"
        >
          <ArrowLeft className="size-4 shrink-0" aria-hidden />
          <span className="truncate">{album.name}</span>
        </Link>
      }
    />
  )
}

/**
 * Photos on a map: photos near each other on screen are one marker showing
 * the newest; opening a group zooms to it, a single photo opens. The panel
 * lists what is in view, newest first. Places come only from each photo's
 * encrypted details, put on the map here; only map tiles are fetched.
 */
function PlacesMap({ photos, loading, heading, onSaveHere, focus }: {
  photos: readonly Photo[]
  loading: boolean
  heading?: ReactNode
  /** Offer "Save a place here": the map's centre goes to it. */
  onSaveHere?: (centre: { lat: number; lon: number }) => void
  /** A saved place: the map opens on its circle rather than on every photo. */
  focus?: SavedPlace
}) {
  const { t, i18n } = useTranslation()
  const mapConfig = useMapConfig()
  const { settingsUrl } = useMapSource()
  const [params, setParams] = useSearchParams()
  const located = useMemo(
    () =>
      photos.flatMap((p): Located[] =>
        p.media?.lat !== undefined && p.media.lon !== undefined ? [{ ...p, lat: p.media.lat, lon: p.media.lon }] : [],
      ),
    [photos],
  )
  const byId = useMemo(() => new Map(located.map((p) => [p.id, p])), [located])
  const first = located[0]
  const { container, map, effective } = useKutupMap({ center: first ?? { lat: 20, lon: 0 }, zoom: first ? 11 : 1.5 })
  const [visible, setVisible] = useState<string[]>([])
  const markers = useRef(new Map<string, maplibregl.Marker>())
  const framed = useRef(false)

  const open = useCallback(
    (photo: Photo) =>
      setParams((p) => {
        const next = new URLSearchParams(p)
        next.set('photo', photo.id)
        return next
      }),
    [setParams],
  )

  // Open on every place at once, after the whole library has loaded so a
  // first page of photos does not decide the view.
  useEffect(() => {
    if (!map || framed.current) return
    if (focus) {
      // The place's circle, whatever photos are in it.
      framed.current = true
      const dLat = focus.radiusKm / 111.2
      const dLon = dLat / Math.max(0.01, Math.cos((focus.lat * Math.PI) / 180))
      map.fitBounds(
        [
          [focus.lon - dLon, Math.max(-85, focus.lat - dLat)],
          [focus.lon + dLon, Math.min(85, focus.lat + dLat)],
        ],
        { padding: 40, duration: 0 },
      )
      return
    }
    if (loading || located.length === 0) return
    framed.current = true
    const bounds = new maplibregl.LngLatBounds()
    for (const p of located) bounds.extend([p.lon, p.lat])
    map.fitBounds(bounds, { padding: 80, maxZoom: 14, duration: 0 })
  }, [map, loading, located, focus])

  // Group after every move, and draw the groups as picture markers.
  useEffect(() => {
    if (!map) return
    const drawn = markers.current
    const refresh = () => {
      const bounds = map.getBounds()
      const canvas = map.getCanvas()
      const { clusters, visible: inView } = clusterPoints(
        located,
        {
          west: bounds.getWest(),
          east: bounds.getEast(),
          south: bounds.getSouth(),
          north: bounds.getNorth(),
          zoom: map.getZoom(),
          width: canvas.clientWidth,
          height: canvas.clientHeight,
        },
        MARKER_DISTANCE,
      )
      setVisible(inView)
      const wanted = new Map<string, Cluster>(clusters.map((c) => [`${c.id}:${c.count}`, c]))
      for (const [key, marker] of drawn) {
        if (!wanted.has(key)) {
          marker.remove()
          drawn.delete(key)
        }
      }
      for (const [key, cluster] of wanted) {
        if (drawn.has(key)) continue
        const photo = byId.get(cluster.id)
        if (!photo) continue
        const label = cluster.count > 1 ? t('places.group', { count: cluster.count }) : (photo.file.name ?? '')
        const { root, image } = markerElement(label, cluster.count)
        void thumbnailUrl(photo.file, 'sm').then((url) => {
          if (url) image.src = url
        })
        root.addEventListener('click', (event) => {
          event.stopPropagation()
          const { west, south, east, north } = cluster.bounds
          if (cluster.count > 1 && (west !== east || south !== north)) {
            map.fitBounds([[west, south], [east, north]], { padding: 96, maxZoom: 18 })
          } else {
            open(photo)
          }
        })
        drawn.set(key, new maplibregl.Marker({ element: root }).setLngLat([cluster.lon, cluster.lat]).addTo(map))
      }
    }
    refresh()
    map.on('moveend', refresh)
    map.on('resize', refresh)
    return () => {
      map.off('moveend', refresh)
      map.off('resize', refresh)
      for (const marker of drawn.values()) marker.remove()
      drawn.clear()
    }
  }, [map, located, byId, open, t])

  const inView = useMemo(() => visible.map((id) => byId.get(id)).filter((p): p is Located => Boolean(p)), [visible, byId])
  const days = useMemo(() => daysOf(inView), [inView])
  const openId = params.get('photo')
  const viewerList = inView.some((p) => p.id === openId) ? inView : located
  const viewerIndex = openId ? viewerList.findIndex((p) => p.id === openId) : -1

  if ((loading && photos.length === 0) || mapConfig.isPending) return <GridSkeleton label={t('timeline.loading')} />
  if (!effective) {
    // Saved places stay reachable with maps off: their list, a place's own controls.
    return (
      <div className="space-y-4 px-4 py-6 md:px-8">
        {heading}
        <EmptyState
          title={t('places.mapsOffTitle')}
          description={t('places.mapsOff')}
          action={
            settingsUrl && (
              <Button asChild>
                <a href={settingsUrl}>{t('places.turnOn')}</a>
              </Button>
            )
          }
        />
      </div>
    )
  }

  return (
    <div className="flex h-[calc(100svh-3.5rem)] flex-col md:flex-row">
      <div className="relative h-[55svh] shrink-0 md:h-auto md:min-w-0 md:flex-1">
        <div ref={container} className="size-full" role="region" aria-label={t('places.mapLabel')} data-testid="places-map" />
        {located.length === 0 ? (
          <div className="pointer-events-none absolute inset-x-4 top-4 flex justify-center">
            <p className="pointer-events-auto max-w-md rounded-lg bg-background/95 px-4 py-3 text-center text-sm shadow">
              {t('places.none')}
            </p>
          </div>
        ) : null}
      </div>
      <aside
        aria-label={t('places.inView')}
        className="min-h-0 flex-1 overflow-y-auto border-t border-border md:w-96 md:flex-none md:border-l md:border-t-0"
      >
        <div className="sticky top-0 z-10 space-y-1.5 bg-background/95 px-4 py-3 backdrop-blur-sm">
          {heading}
          <div className="flex items-center gap-2">
            <MapPinned className="size-4 text-muted-foreground" aria-hidden />
            <h1 className="text-sm font-medium">{t('places.count', { count: inView.length })}</h1>
            {onSaveHere && map ? (
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto"
                data-testid="places-save-here"
                onClick={() => {
                  const centre = map.getCenter()
                  onSaveHere({ lat: centre.lat, lon: ((((centre.lng + 180) % 360) + 360) % 360) - 180 })
                }}
              >
                <BookmarkPlus /> {t('savedPlaces.saveHere')}
              </Button>
            ) : null}
          </div>
        </div>
        {inView.length === 0 ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">{located.length > 0 ? t('places.moveMap') : t('places.noneShort')}</p>
        ) : (
          days.map((day) => (
            <section key={day.day} className="pb-3">
              <h2 className="px-4 pb-1.5 pt-2 text-xs font-medium text-muted-foreground">{formatDay(day.day, i18n.language)}</h2>
              <div className="grid grid-cols-3 gap-0.5 px-0.5">
                {day.items.map((photo) => (
                  <PanelTile key={photo.id} photo={photo} onOpen={open} />
                ))}
              </div>
            </section>
          ))
        )}
      </aside>
      {viewerIndex >= 0 ? (
        <PhotoViewer
          photos={viewerList}
          index={viewerIndex}
          onNavigate={(photo) =>
            setParams(
              (p) => {
                const next = new URLSearchParams(p)
                next.set('photo', photo.id)
                return next
              },
              { replace: true },
            )
          }
          onClose={() =>
            setParams(
              (p) => {
                const next = new URLSearchParams(p)
                next.delete('photo')
                return next
              },
              { replace: true },
            )
          }
        />
      ) : null}
    </div>
  )
}
