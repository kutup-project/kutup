import type { Photo } from './library'

// Where a photo shows (docs/plans/photos.md, docs/plans/photos-album-marks.md):
// a photo hidden, or in a hidden album, only in Hidden; one archived, or in
// an archived album, out of the timeline and Places too. Albums show their
// own photos whatever their album marks; a photo hidden on its own stays
// out of every album.

export interface PhotoMarks {
  archived: ReadonlySet<string>
  hidden: ReadonlySet<string>
}

export interface AlbumMarked {
  /**
   * Whether it is known what is hidden and archived. Until then no photo
   * shows (hidden ones must never appear while the marks load, nor when they
   * can't be read), but on the pages of the marks themselves.
   */
  marksKnown: boolean
  /** Photos in your archived albums. */
  inArchivedAlbums: ReadonlySet<string>
  /** Photos in your hidden albums. */
  inHiddenAlbums: ReadonlySet<string>
}

/** Shown only in Hidden: hidden itself, or in a hidden album (or not known yet). */
export function outOfSight(photo: Photo, marks: PhotoMarks, albums: AlbumMarked): boolean {
  return !albums.marksKnown || marks.hidden.has(photo.id) || albums.inHiddenAlbums.has(photo.id)
}

/** Kept out of the timeline and Places: out of sight, archived, or in an archived album. */
export function outOfTimeline(photo: Photo, marks: PhotoMarks, albums: AlbumMarked): boolean {
  return outOfSight(photo, marks, albums) || marks.archived.has(photo.id) || albums.inArchivedAlbums.has(photo.id)
}
