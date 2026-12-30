# Photos screens over the Drive sources — plan

**Status:** proposed, for review before any code moves. It follows
[`drive-source.md`](drive-source.md): the Drive screens now read through
`DriveSource` and live in `@kutup/drive-screens`; this series does the same
for Photos, so a second implementation (the Kutup Home drive: plain files in
plain folders, no end-to-end encryption) can show the timeline, the map of
places and the viewer over its own files.

**Rule for every PR of this series** (as in Drive's): Kutup looks and behaves
exactly as before, Kutup's build never contains a plain implementation, and
no PR contains anything that only another source needs.

## The series

- **5a. This plan** (step 5 of [`drive-source.md`](drive-source.md)).
- **5b. `MapSource`:** `@kutup/map` reads its config, the relay and the
  access token through a source instead of `@kutup/session`.
- **5c. The library and the bytes through the Drive sources:** the timeline,
  places and viewer read folders, files, thumbnails and content through
  `DriveSource`, and the photo-only parts through a small `PhotosSource`.
- **5d. Kutup's optional features behind capabilities and slots:** marks
  (favourites, archive, hidden), saved places, albums, editing details,
  the image editor, uploads, the trash page, duplicates and large files.
- **5e. Session and frame:** `SessionSource` and a generic `PhotosFrame`, as
  Drive's PR 2.
- **5f. The move** into `@kutup/photos-screens`.

Each PR keeps Kutup's unit tests and the Photos browser suite green. 5b is
independent of the rest and can go first.

## Where the screens touch Kutup today

Measured at `e990369c4` (`apps/photos/src/features`, 8,635 lines
without tests), by what each folder imports from Kutup's own packages:

| Folder | Lines | Kutup-only imports | Goes to |
|---|---|---|---|
| `library` | 1,118 | drive-core (files, folders, names, original, thumbnails, thumbnailQueue, metadataGuard, identity), crypto (photosLibrary, contentHash), session (store, client, accountHead, accountRecords, reauth, pin) | `DriveSource` for listings and bytes; `PhotosSource` for the library's folders and marks |
| `timeline` | 1,124 | drive-core (mutations, thumbnails, keyring, fileShares), drive-ui `FileShareDialog`, files (fetchDecrypt, streamDownload, zipDownload) | `DriveSource` (`thumbnail`, `downloadFile`, `downloadSelectionZip`, `useTrashFile`); sharing as Drive's slot |
| `viewer` | 1,456 | drive-core (original, playback, mutations), files/thumbnails | `DriveSource` (`read`, `openPlayback`); editing details behind a capability |
| `places` | 665 | map (config, useKutupMap, cluster), crypto/photosLibrary (saved places) | `MapSource`; saved places behind a capability |
| `albums` | 1,796 | drive-core (access, identity pins, link settings, public sharing, keyring), crypto/album, contacts-core | stays Kutup's: slots and its own routes |
| `upload` | 477 | drive-core (thumbnailQueue, names), files/upload, drive-ui upload store | `DriveSource.useUploadActions` |
| `public` | 595 | crypto (linkFragment, album, driveEnvelope), drive-core (publicSharing, linkReports) | stays Kutup's (public album links) |
| `trash`, `duplicates`, `largeFiles`, `settings`, `search`, `editor` | 1,404 | drive-core (trash, mutations, folders), session | `DriveSource` and capabilities, folder by folder in 5d |

`@kutup/map` itself reads Kutup's session in three places: `config.ts` asks
`/maps` with the session's client, `relay.ts` adds the access token to
relayed requests, and `useKutupMap.ts` refreshes the token when a relayed
request fails with 401.

## 5b: `MapSource`

```ts
interface MapSource {
  /** The administrator's providers and the person's choices (Kutup: GET /maps). */
  useMapConfig: () => UseQueryResult<MapConfig>
  /** Signs relayed tile requests; null when this source has no relay. */
  relay: { token: () => string | null; refresh: () => Promise<unknown> } | null
  /** Where the person changes their map settings; null for none. */
  settingsUrl: string | null
}
```

Kutup's implementation (`@kutup/map/kutupSource`) is today's code,
unchanged: the same query key, so the account app's settings page and every
map share one cache. Saving the person's choices and the admin page's cache
key stay there too: only Kutup's account app and Maps change map settings,
so they are not on the interface. Maps, Chat, Photos and the account app
pass it at their roots (`MapSourceProvider`). A source
without a relay gives a config whose providers are direct (the PMTiles kind
already is, `proxyUrl: null`), so `usesRelay` and `effectiveMap` need no
change.

This step is useful on its own: with it, another app can show the
[PMTiles provider](maps.md#a-pmtiles-provider) from a file its own server
serves, with the same `MapView`, clustering and styles.

## 5c: the library and the bytes

**Most of what Photos reads is on `DriveSource` already.** Photos are Drive
files: the library is a set of folders and their files, and the viewer reads
a file's content or plays it. `DriveSource` has `useFolders`,
`useFolderFiles`, `thumbnail` and `thumbnailStamp`, `read`, `openPlayback`
(with progress), `downloadFile`, `downloadSelectionZip` and `useTrashFile`, and
`FileView.media` is `MediaView` (Kutup's `MediaMetadataV1` names). So the
proposal is that the Photos screens take **both** sources:

- **`DriveSource`** for folders, files and bytes, as in Drive;
- **`PhotosSource`** for what only Photos has:

```ts
interface PhotosSource {
  readonly capabilities: PhotosCapabilities
  /** The folders the library reads (Kutup: the upload folder and those added in settings). */
  useLibraryFolders: () => UseQueryResult<FolderView[]>
  /** The original of a photo, with progress (Kutup: drive-core's `original`). */
  readOriginal: (folder: FolderView, file: FileView, onProgress?: (read: number, total: number) => void, signal?: AbortSignal) => Promise<Blob>
  /** Where a photo's folder opens in Drive (Kutup: the Drive app's address). */
  folderUrl: (folder: FolderView) => string
}

interface PhotosCapabilities {
  marks: boolean          // favourites, archive, hidden (Kutup: the photosLibrary records)
  savedPlaces: boolean
  albums: boolean
  trash: boolean
  editDetails: boolean
  uploads: boolean
  librarySettings: boolean
}
```

`useLibrary`, `joinLivePhotos`, the timeline's days and the duplicate keys
stay in the screens and work on `FolderView` and `FileView`; `Photo` keeps
its shape with those types. `MediaView` gains the three fields the screens
show and `MediaMetadataV1` already has: `takenOffset`, `caption` and `tags`.
Kutup's `Folder` and `DriveFile` still *are* the views, so nothing is copied
and the query keys stay drive-core's.

## 5d: Kutup's features behind capabilities and slots

Each is off for a source without it, and its menu items, pages and routes
are not shown. Kutup's code for each stays where its reviews left it:

- **Marks** (favourites, archive, hidden, the hidden gate): `useMarks` on
  `PhotosSource`, present with `marks`. The `photosLibrary` account records
  stay in Kutup's implementation. Hiding works inside the timeline, places
  and search, so it is part of the interface, not a slot.
- **Hidden photos fail closed.** While the marks are loading, or when they
  could not be read, a screen shows no photo rather than all of them. So
  "marks not known" is a state of its own on the interface, not empty sets:

  ```ts
  type MarksState =
    | { known: false; error: boolean }           // loading, or could not be read
    | { known: true; marks: Marks }

  useMarks: () => MarksState
  ```

  The timeline, Places and search take the photos to show only from a
  `known` state; with `known: false` they show the loading or error state
  and no photos. The sets exist only once read, so no implementation can
  hand empty sets in their place. Without `marks` the screens have no
  hidden photos and need no gate. (Today's `useMarks` gives empty sets
  until its data is there; that is being fixed separately, and this keeps
  it from coming back.)
- **Saved places:** `SavedPlacePage` and `SavePlaceDialog` behind
  `savedPlaces`. `AlbumPlacesPage` stays with the albums.
- **Albums**, shared and public albums, join requests: Kutup's routes and
  dialogs, passed in as slots (`AddToAlbumDialog`, `ShareDialog`) and as
  extra routes, as Drive's sharing dialogs are.
- **Editing details**, the image editor: slots behind `editDetails`.
- **Uploads**, Takeout import: through `DriveSource.useUploadActions` into the
  library's upload folder, behind `uploads`.
- **Trash, duplicates, large files, settings:** through `DriveSource`, each
  behind its capability.

## 5e and 5f: session, frame, the move

As Drive's PR 2: a `SessionSource` (account id, the shortcuts preference),
a generic `PhotosFrame` whose account parts are props, the strings as the
package's own namespace (en, tr), then `features/*` moves to
`@kutup/photos-screens` with a lint rule that keeps it off drive-core,
crypto and session. Kutup's app becomes its boot, the frame with Kutup's
parts, and the routes, given Kutup's sources.

## Questions for review

Answered on the PR: two sources; the library stays whole in this series
(`useLibrary` is the only place that knows it arrives whole, so pages can
come later in a plan of their own); `MapSource` explicit; albums and editing
as slots; `useMarks` on the interface in 5d, failing closed as above.

1. **Two sources or one?** Proposed: the screens take `DriveSource` for files
   and bytes plus a small `PhotosSource`, rather than a `PhotosSource` that
   repeats Drive's reads. Is reusing `DriveSource` here right?
2. **A large library.** `useLibrary` loads every listing of the library's
   folders and sorts on the device. A library of years of phone photos can
   reach 100,000 items. Should the interface allow loading in pages (newest
   first, by month) now, with Kutup's implementation loading everything as
   today, or keep it whole until a source needs pages?
3. **`MapSource` explicit or defaulted?** Proposed: every app passes one
   (explicit), so no app reaches Kutup's session through `@kutup/map`. Or
   should `@kutup/map` fall back to Kutup's when none is given?
4. **Slots or operations** for albums and editing: dialogs passed in as
   components (as Drive's sharing), or operations on `PhotosSource` with the
   dialogs in the screens?
5. **Marks now or later?** Put `useMarks` on the interface in 5d, or leave
   marks wholly Kutup's until another source has them?
