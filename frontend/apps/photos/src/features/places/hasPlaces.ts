import type { Photo } from '../library/library'

/**
 * Whether any of `photos` has a place to put on a map. Apart from the map
 * page, so asking does not load the map (maplibre, about a megabyte).
 */
export function hasPlaces(photos: readonly Photo[]): boolean {
  return photos.some((p) => p.media?.lat !== undefined && p.media.lon !== undefined)
}
