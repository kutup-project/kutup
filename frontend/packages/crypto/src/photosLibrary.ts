// The Photos library record (docs/plans/photos.md): an account's own marks
// on photos, an account record under its master key, bound to its key
// binding (docs/plans/w1-account-record.md), kept in the account-records
// store's `photosLibrary` scope (docs/plans/account-records.md). Rust owns
// the format; this module only moves text and bytes.
import type { MasterKeys } from './masterKeys'
import { getCryptoWasm } from './rustWasm'

/** Whose record: the account's master key and its key binding (`session.envelopeBinding`). */
export interface PhotosLibraryOwner {
  /** The account's master keys (`session.masterKeys`). */
  masterKeys: MasterKeys
  binding: string
}

/**
 * The record's marks. `v` is the format version (written as 1 when absent);
 * an opened record also carries whatever a newer client added, which a
 * spread (`{ ...marks, favourites }`) keeps for the next seal
 * (docs/plans/format-evolution.md).
 */
export interface PhotosLibraryMarks {
  v?: number
  favourites: string[]
  archived: string[]
  hidden: string[]
  /** Albums (their ids) first in the album list (docs/plans/photos-album-marks.md). */
  pinnedAlbums?: string[]
  /** Albums out of the album list, their photos out of the timeline and Places. */
  archivedAlbums?: string[]
  /** Albums, and their photos, only in Hidden. */
  hiddenAlbums?: string[]
  /** Places you named (docs/plans/photos-saved-places.md), by id. */
  savedPlaces?: SavedPlace[]
  /** How the album list is sorted (absent: the album changed last first). */
  albumSort?: AlbumSort
}

/** A place you named: photos taken within `radiusKm` of its centre are in it. */
export interface SavedPlace {
  /** A random uuid, the same through renames and moves. */
  id: string
  name: string
  lat: number
  lon: number
  /** One of {@link PLACE_RADII_KM}. */
  radiusKm: number
}

/** A saved place's radii, in kilometres (Ente's location tags' values; Rust checks them). */
export const PLACE_RADII_KM = [1, 2, 10, 20, 40, 80, 200, 400, 1200] as const

/** The album list's sort: changed last, by name, made last, made first. */
export type AlbumSort = 'updated' | 'name' | 'newest' | 'oldest'

/** Seal `marks` (any order) as revision `revision` of the record `recordId`. */
export async function sealPhotosLibrary(
  marks: PhotosLibraryMarks,
  owner: PhotosLibraryOwner,
  recordId: string,
  revision: number,
): Promise<string> {
  return (await getCryptoWasm()).sealPhotosLibrary(
    JSON.stringify({ v: 1, ...marks }),
    owner.masterKeys,
    owner.binding,
    recordId,
    revision,
  )
}

/** Open the record `recordId` of this account: its marks and the revision it was sealed at. */
export async function openPhotosLibrary(
  envelope: string,
  owner: PhotosLibraryOwner,
  recordId: string,
): Promise<{ marks: PhotosLibraryMarks; revision: number }> {
  const opened = (await getCryptoWasm()).openPhotosLibrary(envelope, owner.masterKeys, owner.binding, recordId)
  return { marks: JSON.parse(opened.plaintext) as PhotosLibraryMarks, revision: opened.revision }
}
