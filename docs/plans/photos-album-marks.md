# Photos: pin, archive and hide an album (proposal)

Status: **approved 2026-12-14** (as proposed), **built** (see "As built"). The Photos parity list's row "Pin, archive,
hide an album" ([`photos-parity.md`](photos-parity.md), Albums), marked
**format** there: the account's library record.

## What Ente does

Ente keeps an album's visibility in the album's magic metadata: the owner's
(`magicMetadata.visibility`, `order` for pinned) or, for an album shared
with you, your own copy (`sharedMagicMetadata`), so each person decides for
themselves (`web/packages/new/photos/services/collection.ts`:
`isArchivedCollection`, `isHiddenCollection`; `CollectionHeader.tsx`, the
album menu).

- **Pin** (`order = 1`): the album comes first in the album list, with a pin
  on its card; the rest keep the list's sort.
- **Archive**: the album leaves the album list for the Archive section, and
  its photos leave the timeline ("All"): `deriveArchivedFileIDs` is the
  archived photos plus every photo in an archived album
  (`apps/photos/src/components/gallery/reducer.ts`). Opened, the album
  still shows all its photos.
- **Hide**: the album and its photos move behind the Hidden section's lock;
  they are left out of the timeline, the album list, search and places.

All three work on albums shared with you, and none is seen by anyone else.

## Kutup

The marks are the account's own, like favourites, archived and hidden for
photos, so they go in the same record: the `photosLibrary` account record
(`crates/kutup-crypto/src/photos_library.rs`, `marks.ts`), sealed under the
master key and covered by the account head. No server change, no schema.
An album shared with you is marked the same way, and its owner never knows.

### Format

Three optional lists in `PhotosLibraryV1`, album ids (the Drive collection
ids), sorted and deduplicated by `canonicalize` like the photo lists:

```json
{ "v": 1, "favourites": [], "archived": [], "hidden": [],
  "pinnedAlbums": [], "archivedAlbums": [], "hiddenAlbums": [] }
```

`v` stays 1: older clients already keep unknown fields (`extra`) and write
them back, as with `albumSort`
([`format-evolution.md`](format-evolution.md)). Two devices' first records
merge the lists as the photo marks do (`marksOf`). An id whose album is
gone (deleted, or no longer shared with you) is dropped at the next write.

### Behaviour

| | Album list | Timeline, places, map | Search | The album itself |
|---|---|---|---|---|
| **Pinned** | first, with a pin; the sort within pinned and the rest unchanged | — | — | — |
| **Archived** | left out; listed at the top of the Archive page | its photos left out (as archived photos) | shown (as archived photos are today) | all its photos, hidden photos excepted |
| **Hidden** | left out; listed in Hidden, behind its lock | its photos left out | its photos left out | opened only from Hidden |

- One state at a time for archive and hide (hiding an archived album takes
  it out of the archive, as Ente); pin goes with either but only shows in
  the main list.
- A photo also in a visible album still shows there: the marks hide an
  album's photos from the timeline, not from other albums. A photo hidden
  on its own stays hidden everywhere, as now.
- The timeline needs to know which photos are in archived and hidden
  albums: the photos of those albums are read with the library (the
  albums' item lists are already fetched for album pages), so the
  timeline's filter is one set as now.
- Public links and the people an album is shared with see no change.

### Where

- **Rust** (`photos_library.rs`): the three lists, canonical order, tests
  (round trip, old record without them, a newer field kept).
- **Web** (`marks.ts`): `albumMarks` and `setAlbumMark(kind, ids, on)`;
  `sortAlbums` puts pinned first; `AlbumsPage` leaves archived and hidden
  out; Archive and Hidden pages list their albums above the photos;
  timeline, places and search leave out the photos of archived and hidden
  albums; the album page's menu gets Pin/Unpin, Archive/Unarchive,
  Hide/Unhide. Strings in en and tr.
- **Tests**: unit tests for the filters and the sort; a browser spec
  (archive an album: its photos leave the timeline and it shows in
  Archive; hide one: it is only in Hidden after the unlock; pin: first in
  the list).
- **Docs**: this note's "As built", `photos-parity.md` row ✅.

## As built

- `PhotosLibraryV1` (`crates/kutup-crypto/src/photos_library.rs`) has
  `pinnedAlbums`, `archivedAlbums`, `hiddenAlbums`: uuids, sorted without
  repeats, written only when not empty, at most 10,000 together
  (`MAX_MARKED_ALBUMS`). Records without them read as before.
- `marks.ts`: `withAlbumMark` (archive takes an album out of hidden and
  hidden out of archived; with the album list, the marks of albums gone are
  dropped in the same write) and `Marks.setAlbum`. Two raced records merge
  their album marks as their photo marks.
- `useAlbumMarkedPhotos` (`albums.ts`) reads the items of the archived and
  hidden albums through the album pages' own query, and the library
  context carries `inArchivedAlbums` and `inHiddenAlbums`.
  `library/visibility.ts` holds the two rules (`outOfSight`,
  `outOfTimeline`) the timeline, Places, Favourites, Archive and search use.
- The album list leaves archived and hidden albums out and puts pinned ones
  first (`listedAlbums`, `sortAlbums`), a pin on their card; with every
  album marked it says where they are. Archive and Hidden list their albums
  above their photos. A hidden album's page is behind `HiddenGate`;
  hiding the open album goes back to Albums.
- The album menu has Pin/Unpin, Archive/Unarchive, Hide/Unhide, for your
  albums and those shared with you.
- Tests: Rust (canonical form, uuid and order checks), unit
  (`marks.test.ts`, `order.test.ts`, `visibility.test.ts`), browser spec
  241 (`tests/e2e/specs/241-photos-album-marks.spec.ts`, account suite).

## Until the marks are known

No photo shows on the timeline, in search or in Places, and no album is
named, before the marks and the hidden albums' photos are read (fixed
2026-12-30: empty marks were taken for "nothing is hidden", so hidden photos
showed while the record loaded, and stayed when it couldn't be read). If the
record can't be read, the page says the library could not be loaded. A hidden
album that can't be read (its server is away) doesn't hold the library back:
your own photos in it show until it answers.
