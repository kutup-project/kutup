import { describe, expect, it } from 'vitest'
import { albumMarkedPhotos } from '../albums/albums'
import type { Photo } from './library'
import { outOfSight, outOfTimeline } from './visibility'

// Where a photo shows (docs/plans/photos-album-marks.md): hidden on its own
// or by its album only in Hidden; archived on its own or by its album out
// of the timeline and Places as well.

const photo = (id: string) => ({ id }) as Photo
const none = new Set<string>()

describe('a photo out of the timeline or out of sight', () => {
  const marks = { archived: new Set(['archived']), hidden: new Set(['hidden']) }
  const albums = { marksKnown: true, inArchivedAlbums: new Set(['byArchivedAlbum']), inHiddenAlbums: new Set(['byHiddenAlbum']) }

  it('is out of sight when hidden or in a hidden album', () => {
    expect(['plain', 'archived', 'hidden', 'byArchivedAlbum', 'byHiddenAlbum'].filter((id) => outOfSight(photo(id), marks, albums))).toEqual([
      'hidden',
      'byHiddenAlbum',
    ])
  })

  it('is out of the timeline when out of sight, archived, or in an archived album', () => {
    expect(['plain', 'archived', 'hidden', 'byArchivedAlbum', 'byHiddenAlbum'].filter((id) => outOfTimeline(photo(id), marks, albums))).toEqual([
      'archived',
      'hidden',
      'byArchivedAlbum',
      'byHiddenAlbum',
    ])
  })

  it('is out of sight, whatever it is, until the marks are known', () => {
    const unread = { archived: none, hidden: none }
    const unknown = { marksKnown: false, inArchivedAlbums: none, inHiddenAlbums: none }
    expect(outOfSight(photo('hidden'), unread, unknown)).toBe(true)
    expect(outOfTimeline(photo('hidden'), unread, unknown)).toBe(true)
  })
})

describe('the photos of marked albums', () => {
  it('are the items of archived and hidden albums, a hidden mark winning', () => {
    const items = new Map([
      ['archivedAlbum', [photo('p1'), photo('p2')]],
      ['hiddenAlbum', [photo('p2'), photo('p3')]],
      ['plainAlbum', [photo('p4')]],
    ])
    const { inArchivedAlbums, inHiddenAlbums } = albumMarkedPhotos(items, new Set(['archivedAlbum']), new Set(['hiddenAlbum']))
    expect([...inArchivedAlbums].sort()).toEqual(['p1', 'p2'])
    expect([...inHiddenAlbums].sort()).toEqual(['p2', 'p3'])
    expect(albumMarkedPhotos(items, none, none).inHiddenAlbums.size).toBe(0)
  })
})
