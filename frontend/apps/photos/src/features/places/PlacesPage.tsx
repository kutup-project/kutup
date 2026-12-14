import { ArrowLeft, MapPinned } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { thumbnailUrl } from '@kutup/drive-core/thumbnails'
import { clusterPoints, type Cluster } from '@kutup/map/cluster'
import { useMapConfig } from '@kutup/map/config'
import { maplibregl, useKutupMap } from '@kutup/map/useKutupMap'
import { appUrl } from '@kutup/session/apps'
import { Button } from '@kutup/ui/components/button'
import { EmptyState } from '@kutup/ui/components/states'
import { GridSkeleton } from '@kutup/ui/components/skeleton'
import { formatDay } from '../library/format'
import type { Photo } from '../library/library'
import { useLibraryContext } from '../library/libraryContext'
import { outOfTimeline } from '../library/visibility'
import { daysOf } from '../library/timeline'
import { useAlbumItems, useAlbums } from '../albums/albums'
import { useThumbnail } from '../timeline/useThumbnail'
import { PhotoViewer } from '../viewer/PhotoViewer'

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
  const library = useLibraryContext()
  const { photos, marks, loading } = library
  const shown = useMemo(() => photos.filter((p) => !outOfTimeline(p, marks, library)), [photos, marks, library])
  return <PlacesMap photos={shown} loading={loading} />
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
  if (albums.isPending || (album && items.isPending)) return <GridSkeleton label={t('albums.loading')} />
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
function PlacesMap({ photos, loading, heading }: { photos: readonly Photo[]; loading: boolean; heading?: ReactNode }) {
  const { t, i18n } = useTranslation()
  const mapConfig = useMapConfig()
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
    if (!map || framed.current || loading || located.length === 0) return
    framed.current = true
    const bounds = new maplibregl.LngLatBounds()
    for (const p of located) bounds.extend([p.lon, p.lat])
    map.fitBounds(bounds, { padding: 80, maxZoom: 14, duration: 0 })
  }, [map, loading, located])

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
    return (
      <div className="px-4 py-6 md:px-8">
        <EmptyState
          title={t('places.mapsOffTitle')}
          description={t('places.mapsOff')}
          action={
            <Button asChild>
              <a href={appUrl('account', '/settings/maps')}>{t('places.turnOn')}</a>
            </Button>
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
