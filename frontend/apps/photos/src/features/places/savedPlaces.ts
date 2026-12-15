import type { PhotosLibraryMarks, SavedPlace } from '@kutup/crypto/photosLibrary'
import type { Photo } from '../library/library'
import { fold, queryWords } from '../search/photoSearch'

// Places you named (docs/plans/photos-saved-places.md): a name, a centre and
// a radius, kept in the Photos library record. A photo is in one when the
// distance from the centre, along the ground, is at most the radius.

/** The Earth's mean radius, in kilometres. */
const EARTH_KM = 6371.0088

/** Great-circle (haversine) distance between two points, in kilometres. */
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLon = (b.lon - a.lon) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Whether a point is in the place. */
export function insidePlace(place: SavedPlace, point: { lat: number; lon: number }): boolean {
  return distanceKm(place, point) <= place.radiusKm
}

/** The photos taken in the place (those with coordinates). */
export function photosInPlace(photos: readonly Photo[], place: SavedPlace): Photo[] {
  return photos.filter((p) => p.media?.lat !== undefined && p.media.lon !== undefined && insidePlace(place, { lat: p.media.lat, lon: p.media.lon }))
}

/** The places whose name holds every word asked, as search matches albums. */
export function placesMatching(places: readonly SavedPlace[], query: string): SavedPlace[] {
  const words = queryWords(query)
  if (!words.length) return []
  return places.filter((place) => words.every((word) => fold(place.name).includes(word)))
}

/** Degrees to six decimals, as the record keeps them (about 10 cm). */
export function sixDecimals(degrees: number): number {
  return Math.round(degrees * 1e6) / 1e6
}

/** The places sorted by name, for lists. */
export function byName(places: readonly SavedPlace[], locale?: string): SavedPlace[] {
  return [...places].sort((a, b) => a.name.localeCompare(b.name, locale, { sensitivity: 'base', numeric: true }) || a.id.localeCompare(b.id))
}

/** The marks with `place` saved: a new one added, an existing id replaced. */
export function withPlace(marks: PhotosLibraryMarks, place: SavedPlace): PhotosLibraryMarks {
  const kept = (marks.savedPlaces ?? []).filter((p) => p.id !== place.id)
  return { ...marks, savedPlaces: [...kept, { ...place, name: place.name.trim(), lat: sixDecimals(place.lat), lon: sixDecimals(place.lon) }] }
}

/** The marks without the place `id`. */
export function withoutPlace(marks: PhotosLibraryMarks, id: string): PhotosLibraryMarks {
  if (!marks.savedPlaces?.some((p) => p.id === id)) return marks
  return { ...marks, savedPlaces: marks.savedPlaces.filter((p) => p.id !== id) }
}

/** Two records' places together, by id; `first`'s copy wins on the same id. */
export function mergedPlaces(first: readonly SavedPlace[] = [], second: readonly SavedPlace[] = []): SavedPlace[] {
  const ids = new Set(first.map((p) => p.id))
  return [...first, ...second.filter((p) => !ids.has(p.id))]
}
