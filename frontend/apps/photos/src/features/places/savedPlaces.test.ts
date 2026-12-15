import { describe, expect, it } from 'vitest'
import type { SavedPlace } from '@kutup/crypto/photosLibrary'
import type { Photo } from '../library/library'
import { byName, distanceKm, insidePlace, mergedPlaces, photosInPlace, placesMatching, sixDecimals, withoutPlace, withPlace } from './savedPlaces'

// Saved places (docs/plans/photos-saved-places.md): a photo is in a place
// when its distance along the ground from the centre is at most the radius,
// a true circle at any latitude and across the 180° line.

const place = (over: Partial<SavedPlace> = {}): SavedPlace => ({ id: 'p1', name: 'Home', lat: 0, lon: 0, radiusKm: 10, ...over })
/** How far one degree of latitude is, in km, on the mean sphere. */
const KM_PER_DEG = (Math.PI / 180) * 6371.0088

describe('inside a place', () => {
  it('is a circle at the equator: just in, just out', () => {
    const p = place({ radiusKm: 10 })
    expect(insidePlace(p, { lat: 9.99 / KM_PER_DEG, lon: 0 })).toBe(true)
    expect(insidePlace(p, { lat: 10.01 / KM_PER_DEG, lon: 0 })).toBe(false)
    expect(insidePlace(p, { lat: 0, lon: 9.99 / KM_PER_DEG })).toBe(true)
    expect(insidePlace(p, { lat: 0, lon: 10.01 / KM_PER_DEG })).toBe(false)
  })

  it('stays a circle at 60°N, where a degree of longitude is half as long', () => {
    const p = place({ lat: 60, radiusKm: 10 })
    // East: 10 km is about twice as many degrees as at the equator.
    expect(insidePlace(p, { lat: 60, lon: 19.5 / KM_PER_DEG })).toBe(true)
    expect(insidePlace(p, { lat: 60, lon: 20.5 / KM_PER_DEG })).toBe(false)
    // North: the same degrees as at the equator (Ente's ellipse doubles these).
    expect(insidePlace(p, { lat: 60 + 9.99 / KM_PER_DEG, lon: 0 })).toBe(true)
    expect(insidePlace(p, { lat: 60 + 10.5 / KM_PER_DEG, lon: 0 })).toBe(false)
  })

  it('wraps across the 180° line', () => {
    const p = place({ lat: -17, lon: 179.98, radiusKm: 10 })
    expect(insidePlace(p, { lat: -17, lon: -179.98 })).toBe(true)
    expect(distanceKm(p, { lat: -17, lon: -179.98 })).toBeLessThan(5)
  })

  it('takes the photos with coordinates inside', () => {
    const photo = (id: string, lat?: number, lon?: number) => ({ id, media: lat === undefined ? undefined : { lat, lon } }) as unknown as Photo
    const photos = [photo('near', 0.01, 0.01), photo('far', 1, 1), photo('none')]
    expect(photosInPlace(photos, place()).map((p) => p.id)).toEqual(['near'])
  })
})

describe('places by name', () => {
  const places = [place({ id: 'a', name: 'Kadıköy home' }), place({ id: 'b', name: 'Antalya coast' }), place({ id: 'c', name: 'Home office' })]

  it('are found by every word, folded as photo search folds', () => {
    expect(placesMatching(places, 'home').map((p) => p.id)).toEqual(['a', 'c'])
    expect(placesMatching(places, 'kadikoy HOME').map((p) => p.id)).toEqual(['a'])
    expect(placesMatching(places, '')).toEqual([])
  })

  it('are listed by name', () => {
    expect(byName(places, 'en').map((p) => p.id)).toEqual(['b', 'c', 'a'])
  })
})

describe('saving places in the record', () => {
  const none = { favourites: [], archived: [], hidden: [] }

  it('adds a new place, replaces one by id, keeps six decimals and a trimmed name', () => {
    let marks = withPlace(none, place({ id: 'a', name: ' Home ', lat: 41.01513777, lon: 28.9795301 }))
    expect(marks.savedPlaces).toEqual([place({ id: 'a', name: 'Home', lat: 41.015138, lon: 28.97953 })])
    marks = withPlace(marks, place({ id: 'a', name: 'House', radiusKm: 2 }))
    expect(marks.savedPlaces).toEqual([place({ id: 'a', name: 'House', radiusKm: 2 })])
    expect(sixDecimals(1.0000004)).toBe(1)
  })

  it('deletes a place, and leaves the record as it was when there is none', () => {
    const marks = withPlace(none, place({ id: 'a' }))
    expect(withoutPlace(marks, 'a').savedPlaces).toEqual([])
    expect(withoutPlace(none, 'a')).toBe(none)
  })

  it('merges two records by id, the first copy winning', () => {
    const merged = mergedPlaces([place({ id: 'a', name: 'Mine' })], [place({ id: 'a', name: 'Theirs' }), place({ id: 'b' })])
    expect(merged.map((p) => `${p.id}:${p.name}`)).toEqual(['a:Mine', 'b:Home'])
  })
})
