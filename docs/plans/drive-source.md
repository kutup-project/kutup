# Drive screens over a `DriveSource` — plan

**Status:** PR 1 merged (#458, 2026-11-28): the Drive screens in
`apps/drive/src/features` read their data only through `@kutup/drive-source`;
Kutup's implementation is in `apps/drive/src/source`. **PR 2 is proposed below
("PR 2: the screens move, with a session and public links"), for review before
any code moves.** The Kutup Home drive (`kutup-home-drive`, plain files in plain
folders, no end-to-end encryption) is the second implementation this enables;
its server is built and waiting for the screens.

**Rule for every PR of this series:** Kutup looks and behaves exactly as
before, Kutup's build never contains a plain implementation, and no PR
contains anything that only the home drive needs.

## The series

1. **`DriveSource` with Kutup's encrypted implementation.** The screens in
   `apps/drive/src/features/` read their data only through
   `@kutup/drive-source`; Kutup's implementation lives in `drive-core`.
2. **The screens move** into a shared package (`@kutup/drive-screens`, name to
   agree), together with a `SessionSource` (who is signed in, preferences,
   sign-out, feedback, the app list, the account header state; Kutup's
   hand-over between apps, `fork` and `childBoot`, stays in Kutup's).
3a. **Where a file opens, search on a server, history without collab**
   (below): the last of Kutup's shared code the screens imported.
3b. **Fixed folders, reports, the lockup, the New menu** (below).
3d. **`DocumentStore`** in the editors: loading and saving a document,
   versions, thumbnails, embedded pictures; the file page over the sources.
   First, Kutup's sources move to `@kutup/drive-kutup` (a move only), so
   Office can pass them too.
3e. **`CollabCrypto`**: frames, the sender check, devices, the socket.
4. **A PMTiles provider type** in `@kutup/map` and its config
   ([`maps.md`](maps.md#a-pmtiles-provider)).
5. **The Photos screens** over the same sources, with a `MapSource`
   ([`photos-source.md`](photos-source.md)).

## This PR: the interface

`packages/drive-source/src/source.ts`. Decided in review:

- **Views, not drive-core's types.** The screens get `FolderView` and
  `FileView`. Kutup's `Folder` and `DriveFile` keep all their fields and
  satisfy the views; Kutup's implementation receives its own objects back and
  narrows them. `FileView` carries the current **revision id** (the base a
  version save or an editor's save names, shown in the details panel).
- **A file's kind is not the source's.** Both apps derive it the same way
  from name and type (`drive-core/kinds`, `editorKind`), so "open in Office"
  is decided alike.
- **Hooks on the source** (`useFolders`, `useFolderFiles`, `useTrash`,
  `useSharedWithMe`, `useSharedByMe`). **Kutup's implementation keeps
  drive-core's query keys exactly**: the editors, Calendar's attachments and
  the upload commit invalidate Drive's lists by those keys.
- **Capabilities instead of branches**, one per Kutup feature another source
  may not have: identity pins, federation, leaving remote shares, invites,
  roles, "editors can share", file links, link passwords, upload links, folder
  colours, thumbnails made by the source.
- **Sharing** is a small common core (shares with people and groups, links)
  with Kutup's extras as optional, flagged operations.
- **Operations** the screens use, all on the interface: folder move and copy
  (Kutup's recursive `copy.ts` and `move.ts` move into its implementation),
  folder colour, empty trash, the shared lists, search (Kutup searches in the
  browser over its decrypted index; another source on its server), the names
  in a folder for the conflict dialog, a new version from a base revision
  (`replaceContent`), downloads by the source's own rules (Kutup's large-file
  handling, File System Access) and a folder as a ZIP, reading for viewers,
  previews, versions.
- **Uploads** report changes (`subscribe`), not only a polled state.
- **Thumbnails:** the screens never draw one. With `serverThumbnails`, the
  source makes them: Kutup's upload engine draws and seals them in the browser
  after an upload (`thumbnailQueue`) inside its implementation; a server source
  makes them on the server. The screens only call `preview`.

**Packaging for the other app** (agreed): the home drive includes Kutup as a
git submodule pinned to a commit, in one pnpm workspace with
`frontend/packages/*`. Kutup's packages stay private and unpublished, and
Kutup promises **no API stability**: the home repository fixes its side when
it moves the pin. Kutup's CI never builds the home edition.

## Where the screens touch encryption today

Measured at `622a2eb8` (`apps/drive/src`, 7,232 lines). These move behind the
interface, into Kutup's implementation in `drive-core`:

| Screen code | What it does with keys or sealed data | Goes to |
|---|---|---|
| `features/uploads/upload.ts` | seals a new file: file key, envelope under the folder key, content hash, metadata, commit | `UploadEngine.upload` |
| `features/uploads/replace.ts` | replaces content: re-keys below the folder epoch, keeps original/state revisions | `UploadEngine.upload` with `version` |
| `features/uploads/folderUpload.ts`, `useUploadActions.ts` | folder uploads, pending uploads, names under the folder key | `UploadEngine` |
| `features/drive/copy.ts` | re-seals a file (and embedded assets) under the target folder | `copyFile` |
| `features/drive/move.ts`, `useMove.ts` | re-keys on move, name conflicts | `moveFile` |
| `features/thumbnails/FileThumbnail.tsx`, `schedule.ts` | opens sealed thumbnails, draws and seals missing ones | `preview` (and Kutup's drawing stays inside its implementation) |
| `features/folder/FolderPage.tsx` | folder key for listings, downloads, public links | the hooks, `download` |
| `features/details/DetailsDialog.tsx`, `versions/VersionHistoryDialog.tsx` | content commitments, signers, revision authors | `versions`, plus Kutup-only details behind `identityPins` |
| `features/quicklook/QuickLook.tsx`, `public/*` | content keys for viewing and playback | `download`, `preview` |
| `features/shared/SharedPage.tsx`, `dialogs/AccessList.tsx`, `ShareDialog.tsx` | remote shares, identity pins, access | sharing (in this PR's next step), `federation` and `identityPins` capabilities |
| `features/search/*` | the encrypted search index | a `search` operation (next step) |

Steps inside PR 1, each keeping Kutup's unit tests green; the Drive browser
suite runs on Kutup's even-numbered nights, so the steps are batched for one
night to cover several:

1. **Kutup's implementation** (`apps/drive/src/source/kutupSource.ts`):
   drive-core's own hooks, unchanged, with a unit test that they are drive-core's
   (so every query key and invalidation stays). It lives in the app, not in
   `drive-core`: the upload, copy and move code it will need is in the app
   today, and after PR 2 the app is exactly "Kutup's screens + Kutup's source".
   **Done** for the lists (folders, a folder's files, trash) and the folder,
   file and trash changes; the trash page reads through it.
2. **Lists and simple changes**: the explorer, folder page, shared pages and
   dialogs read through `useDriveSource()`. **Done.**
3. **Content**: uploads, replace, copy, move, downloads, quick look, versions,
   thumbnails, details. **Done** (3a–3e).
4. **Sharing and search**, then the remaining direct imports removed (a lint
   rule keeps `apps/drive/src/features` off drive-core's internals). **Done**
   (4a–4f): the sharing dialogs as slots, search over the source's index, the
   shared pages, the folder picker; the pure helpers both apps decide alike
   (`kinds`, `editorKind`, `names`, `documents`, `tree`, the restore errors)
   live in `@kutup/drive-source`, re-exported by drive-core.

**Sharing (decided on #458, 2026-11-26).** The source *supplies* the sharing
dialogs as components; the common core is data. Kutup's share dialogs stay
exactly as they are and where their security reviews left them: identity pins,
the key-rotation review and federation live inside them, and they keep reading
drive-core and the pins themselves. The slots are narrow (the screens pass only
what they show):

| Slot | Props | Kutup supplies |
|---|---|---|
| `ShareDialog` | `{ target: ItemRef \| null, open, onOpenChange }` | `ShareDialog` (with `AccessList`) for a folder, `FileShareDialog` for a file (as its owner, or as an editor of a file shared with them), and the federated invite shown after |
| `usePublicLink()` → `{ create(target), dialog }` | none: the screen calls `create` from the menu item and renders `dialog` | the public link made with `useCreatePublicLink` on that click and shown once |
| `AcceptInviteDialog` | `{ open, onOpenChange }` (capability `invites`; null without) | `AcceptInviteDialog` |
| `DetailsBanner` | `{ folder, file }` (null for none) | the content signature check |

The shared lists and the details use only the common data (shares, people,
rights, links, capability flags) and `mayShare` / `mayLink`; no Kutup-only
field reaches them: an identity or federation state stays behind its
capability and in the slot components. The home edition supplies simpler
dialogs of its own.

A public link is the one sharing action that writes on the server as it
starts, so it is not a dialog slot. The first conversion made it one, and it
made its link in an effect when it opened; the screen passes a new target on
every render, so each render made another link (Drive suite, 226 and 228, on
`fea6dfe`). The link is made on the person's click again, as on master, and
nothing on the source's path writes in an effect.

**How the interface grows.** `source.ts` holds what is implemented and used,
nothing more (no stubs); each step adds its part. The whole target, as
reviewed, is `packages/drive-source/src/source.ts` at `afbd1d9`. Two
refinements made while implementing:

- **The views use Kutup's own field names** (`source`, `collectionId`,
  `content.revisionId`, `MediaMetadataV1`'s names), so Kutup's `Folder`,
  `DriveFile` and `TrashEntry` *are* the views: nothing is copied, the screens'
  memoisation sees the same objects, and Kutup's source is drive-core's hooks.
  The folder list is a `FolderTree` (drive-core's `FolderIndex` shape: root,
  children, shared with me).
- **Changes are mutation hooks**, as in drive-core (`useRenameFile()` with
  `mutate`, `isPending`, `error`), not bare promises: the screens keep their
  pending and error states, and Kutup's invalidation stays drive-core's.
- **`kinds.ts` and the restore errors** moved into `@kutup/drive-source`
  (drive-core re-exports them unchanged), so every source decides a file's kind
  and reports a cancelled restore the same way, without a package cycle.

## PR 2: the screens move, with a session and public links

What is left in `apps/drive` that is not Kutup's alone, inventoried on master
2f60920e:

- **The screens use the session for one thing:** the signed-in account's id
  (`useRequiredSession().accountId`, in FolderPage, SearchPage, DetailsDialog
  and VersionHistoryDialog, for "is this mine?"). Besides that: keyboard
  shortcuts (`@kutup/session/shortcuts`: the pure `isShortcutKey` and the
  on/off preference), one link into another app (`appUrl('pass', …)`: "New
  password" in the New menu), and the settings page reads and sets version
  retention with `api` (`/account`) directly.
- **The frame (`app/DriveShell.tsx`)** is half generic (sidebar: New, My files,
  Shared with me, Trash; storage meter) and half the account's (user menu,
  sign-out, feedback, app switcher, UI preferences, the account head-state
  banner).
- **The boot (`app/Boot.tsx`, `App.tsx`)** is Kutup's: `bootChildApp`, fork,
  key-binding checks, the unauthenticated handler, keeping file shares current,
  thumbnail listeners. It stays in Kutup's app.
- **Public link pages (`public/`)** decrypt a link with the key in its URL
  fragment (`@kutup/editors/public/share`) and reuse the explorer
  (`features/explorer`). A plain drive serves public links from its server.

### Proposed shape

1. **`@kutup/drive-screens`** (name to agree): `apps/drive/src/features/*` and
   `public/PublicSharePage` move there unchanged apart from imports, with their
   locale strings (en, tr) as a namespace the app loads. It exports the routes
   (`<DriveRoutes />`), the frame's generic part (`<DriveFrame>`), and the
   public page. It depends on `drive-source`, the UI kit and the editors'
   viewers, never on drive-core or session (the lint rule moves with it).
2. **`SessionSource`** (in `@kutup/drive-source`, next to `DriveSource`; as
   decided in review, data and capabilities only):

   ```ts
   interface SessionSource {
     accountId: string                                   // what owners and uploaders are compared with
     useShortcutsEnabled: () => boolean                  // the shortcuts preference
     setShortcutsEnabled: (on: boolean) => Promise<void>
     newPasswordUrl: ((folderId: string) => string) | null   // capability `passwords`
   }
   ```

   The account's parts of the frame (user menu with sign-out, app switcher,
   banner) are props of `DriveFrame`. `isShortcutKey` is a pure helper and moves
   to the screens package (session re-exports it).
3. **Version retention through the source:** `useVersionRetention()` (already
   on `DriveSource`) gains the choices and a setter, and the settings page uses
   it instead of `api('/account')`.
4. **`PublicSource`** for the public page: `usePublicShare(token)` (what the
   link shows: a file, or a folder's listing), with the content, thumbnail and
   playback reads the page needs. Kutup's implementation is today's
   `editors/public/share` (the key stays in the fragment and in Kutup's code);
   the page itself moves with the screens.
5. **Kutup's app becomes** its boot + `DriveFrame` with Kutup's session parts +
   `DriveRoutes`, given Kutup's `DriveSource`, `SessionSource` and
   `PublicSource`.

As in PR 1: this section and the interfaces first; then the move in steps
(session, retention, public source, then the package move), each with the unit
tests and the Drive suite green.

### Decided in review (#464, 2026-11-28)

1. **Package name:** `@kutup/drive-screens`.
2. **Frame:** a generic `DriveFrame` in the package; the account's parts are
   **props of the frame** (`userMenu`, `appSwitcher`, `banner`), not part of
   `SessionSource`, which holds only data and capabilities: `accountId`, the
   shortcuts preference and its setter, and `newPasswordUrl`. No React
   components in the interface; easy to fake in tests. Kutup's app passes its
   UserMenu, AppSwitcher and HeadStateBanner when it renders the frame.
3. **Strings:** the package ships its own namespace (en, tr) and the app loads
   it; words several apps share stay in `@kutup/i18n` (as `shortcutsSetting`).
   The en/tr completeness check covers the package's locale folder.
4. **`PublicSource`:** a separate, third source. The public page runs with no
   account or session and takes its key from the URL fragment; `DriveSource`
   assumes a signed-in account. Keeping them apart keeps that trust boundary
   visible: the public page cannot reach account calls.

Also agreed: `isShortcutKey` moves into the package (session re-exports it);
the version-retention setter on `DriveSource`.

### Steps

1. **Session** (done): `SessionSource` in `@kutup/drive-source/session`
   (`accountId`, `useShortcutsEnabled`, `setShortcutsEnabled` returning the
   save's promise, `newPasswordUrl`), `SessionSourceProvider` /
   `useSessionSource`. Kutup's is `apps/drive/src/source/kutupSession.ts`
   (today's `useRequiredSession`, `@kutup/session/shortcuts` and
   `appUrl('pass', …)`), provided inside `Boot`. The screens read the account
   id, the shortcuts preference and the vault link from it; the New menu shows
   "New password vault" only with the capability. The lint rule now also keeps
   `@kutup/session/store`, `@kutup/session/apps` and the shortcuts preference
   out of the screens (`isShortcutKey` until step 4).
2. **Retention** (done): `useVersionRetention()` returns the query
   (`UseQueryResult<VersionRetention>`: days, and the choices with the current
   one, sorted) or null where a source has no such setting;
   `useSetVersionRetention()` is the change (a mutation hook). Kutup's keeps
   today's query (key `['me']`, `GET /account`, the choices merged as before)
   and `PATCH /account`. The settings page uses them, shows nothing about
   versions without the setting, and no screen calls the server directly any
   more (the lint rule now also forbids `@kutup/session/client`).
3. **Public source** (done): `PublicSource` in `@kutup/drive-source/public`
   (`loadShare`, `failure`, `retryAfter`, `readable`, `playable`, `download`,
   `openPlayback`, and capability `documents`: `documentUrl`), with
   `PublicFileView` / `PublicShareView` in Kutup's field names and the
   failure codes; `PublicSourceProvider` on the public route only. Kutup's is
   `apps/drive/src/source/kutupPublic.ts`: today's `editors/public/share` (app
   origins loaded first; the key stays in the fragment and in that file).
   `usePlaybackOf` moved unchanged to `@kutup/drive-source/playback` (drive-core
   re-exports it; Photos' public album uses it too). A lint rule keeps the
   public page off drive-core, session, `editors/public/*` and the account
   sources (`useDriveSource`, `useSessionSource`): the trust boundary of the
   review.
4. **Package move** (done): `@kutup/drive-screens`
   (`frontend/packages/drive-screens`) holds the screens (`src/features/*`, moved
   unchanged apart from the shortcut keys below), the public page
   (`./PublicSharePage`) and "not found". It exports:
   - `<DriveFrame userMenu appSwitcher banner sidebarFooter />`: New, the
     sidebar's places, the search and the keyboard shortcuts, with the page in
     an `<Outlet />`. `sidebarFooter` is one prop more than agreed: what Kutup
     shows under the sidebar (feedback and the storage meter) needs the session
     and drive-core, so it is the app's as well.
   - `<DriveRoutes frame={…} />`: the pages in the frame, under the app's
     catch-all route (Kutup keeps its full-screen file routes beside it).
   - `./currentFolder` (the provider the app puts around routes and upload
     panel) and `./LinkDialog` (Kutup's sharing slots show their links in it).
   - Its strings, `./locales/en.json` and `tr.json`, which the app merges as it
     does the editors' (`mergeMessages`, which refuses a key defined twice).
     Kutup's app keeps only the strings of its own code (boot, its sharing
     dialogs and slots). The package's `i18n.test.ts` checks its locale folder
     against its sources (en and tr alike, none empty, none missing); Kutup's
     and the file page's checks load it too.

   Kutup's app is now its boot, its sources, and `KutupFrame` (`DriveFrame` with
   Kutup's head-state banner, app switcher, user menu, feedback and storage
   meter; it also keeps the UI preferences and the people's profile keys
   current, as `DriveShell` did) given to `DriveRoutes`.

   **`isShortcutKey` was not pure:** it also read the account's switch, which is
   the session's. The pure part, `isShortcutPress` (not while typing, not with a
   dialog or menu open, not with a modifier), went to `@kutup/ui/lib/shortcutKey`
   rather than into the screens package: session re-exporting from the screens
   would make a package cycle (screens → editors → session → screens).
   `@kutup/session/shortcuts`' `isShortcutKey` is now "switch on and
   `isShortcutPress`" (Calendar unchanged); the screens combine
   `isShortcutPress` with `useSessionSource().useShortcutsEnabled()`.

   The lint rules moved with the code: `packages/drive-screens/src/**` may not
   import drive-core or any of `@kutup/session`, and `src/public/**` keeps its
   stricter rule. Tailwind scans the package (`packages/ui/src/styles/tokens.css`).

## PR 3a: where a file opens, server search, history helpers

Asked by the home drive after #464 (2026-12-03): the screens still imported
two pieces of Kutup's shared code that a plain drive cannot use. Agreed in
the thread, with its three changes folded in:

1. **Where a file opens is the source's.** `DriveSource.fileAddress(folder,
   file): FileAddress`, either `{ kind: 'page', path }` (a route of this app:
   the screens navigate) or `{ kind: 'url', url }` (another app or page: the
   screens leave). Kutup's is `kutupFileAddress` in `@kutup/editors/paths`:
   today's rule (Drive's own file page, or Office, Maps or Pass with
   `?from=`), unchanged. A page route can be the app's own beside
   `DriveRoutes`, as Kutup's `/file/:cid/:fid` is. `folderPath` is the
   screens' own routes, so it moved to `@kutup/drive-source/routes`;
   `@kutup/editors/paths` re-exports it for Office.
2. **Search is the index or the server, exactly one** (`SearchCapability`,
   checked by the compiler). Kutup keeps `useSearchIndex`. A source may offer
   `useSearch(query, filters, order)` instead, answered by its server:
   - `order` is the toolbar's sort and type filter and `modifiedSince`, the
     filters' `modified` resolved in the browser ("today" is local midnight,
     which the server cannot know). The server answers in that order with
     only those kinds, and the page keeps the order as given (no re-sort), so
     rows never move as pages arrive and a kind filter never leaves an empty
     page while matches wait on later ones.
   - A hit is `{ folder, file?, location }`, `location` the folder names
     below My files (the page puts "My files" first for one's own) or from
     the shared folder down. Pages come with `hasMore` and `loadMore`
     ("Load more" on the page, "N+ results" in the header).
   - `SearchFilters` and the sort's types moved unchanged to
     `@kutup/drive-source/search`; the screens re-export them.
3. **History without collab:** `ORIGINAL`, `HistoryEntry`, `HistoryGroup`,
   `holdsYjsState`, `groupHistory` and `mayDeleteEntry` are in
   `@kutup/editors/historyGroups`, which does not import `@kutup/collab/api`;
   `@kutup/editors/history` re-exports them. The screens import
   `historyGroups`.

4. **"Name taken" through the source** (found by building the screens in
   the home drive's workspace): `NameDialog` imported `asNameTaken` from
   `drive-core/names`, which pulls in crypto, the stream upload and the
   session client, and it knew only Kutup's error shape (409, `code:
   nameTaken`). It now takes `nameTaken: (error) => boolean`; the screens
   pass `DriveSource.isNameTaken`, and Kutup's other callers (Pass's new
   vault, the editors' rename and save-as) pass `drive-core`'s
   `isNameTaken`. `canonicalName` comes from `drive-source/names`.

5. **Interrupted uploads from the app:** `UploadPanel` imported
   `InterruptedUploads` (drive-core's folders, the pending-uploads store, the
   stream upload, the session client) whenever it was mounted. It now takes
   `interrupted?: (onCount) => ReactNode`: Kutup's Drive and Photos pass
   `InterruptedUploads` (it reports how many wait, which decides whether the
   panel shows); an app whose uploads resume another way (tus, the same file
   chosen again) passes nothing. A render prop rather than a node, so the
   count still reaches the panel.

With 1, 3, 4 and 5, the screens' imports no longer reach crypto, collab or the
session client (the home drive's bundle trace, 2026-12-03).

Tests: `fileAddress.test.ts` (each app), `SearchPage.test.tsx` (a server
search: the order asked for, local midnight, the order kept, locations,
"Load more"), the history tests against `historyGroups`, and
`NameDialog.test.tsx` (the caller's "name taken" check).

## PR 3b: fixed folders, reports, the lockup, the New menu

Asked by the home drive once its web app ran against its server
(2026-12-03/04), agreed in the thread before code. Each is a capability or
an optional prop whose default is Kutup's behaviour, so Kutup is unchanged.

1. **Fixed folders.** `FolderView.fixed?: boolean`: the top of a place
   beside My files (a plain drive's group folder or storage). Like the
   root, it is never renamed, moved, copied or moved to trash; sharing,
   links, colour and creating inside stay as `canManage` says. One rule,
   `isFixed` and `mayRemove` in `@kutup/drive-source/tree`, decides it
   everywhere: an item's menu (Rename, Move to trash, Move to, Copy to),
   dragging, the selection bar and bulk actions, and the Delete key. Kutup
   sets it nowhere. The details dialog edits no location, so it needs
   nothing.
2. **Reports are the source's.** `PublicSource.report: ((token, report) =>
   Promise<void>) | null`, `report` being `LinkReport` (the reasons and
   fields Kutup's dialog sends today, `REPORT_REASONS` in
   `@kutup/drive-source/public`). Kutup's is `reportPublicLink` in
   `@kutup/drive-core/linkReports`: today's request, unchanged; Photos' album
   page and Office's file page pass it too. With null, `PublicNotice` shows
   no Report button and no dialog. `ReportLinkDialog` no longer imports the
   session client.
3. **The lockup.** `AppShell` and `DriveFrame` take `lockup?: ReactNode`
   for the sidebar's corner; without it, Kutup's `BrandLockup` as today. A
   name or a mark is not needed: the Kutup Home apps carry the same mark,
   and nothing in these screens puts "Kutup" in a title or a label.
4. **The New menu offers what the source can open.**
   `Capabilities.newDocuments: readonly NewDocument[]`; `NEW_DOCUMENTS` and
   `NewDocument` moved to `@kutup/drive-source/documents` (the screens
   re-export them). The menu keeps its order; with none, it shows folders
   and uploads only, without a separator. Kutup lists `NEW_DOCUMENTS`.

Tests: `tree.test.ts` (the rule), `useCreateActions.test.tsx` (none, some,
all, the order kept, the separator), `PublicNotice.test.tsx` (with and
without reports), `linkReports.test.ts` (Kutup's reasons and request, byte for
byte), `app-shell.test.tsx` (the lockup).

## PRs 3d and 3e: the editors over a `DocumentStore` and a `CollabCrypto`

**Proposed, for review before any code moves.** The editors (notes and code,
office files, whiteboards) and their file page read everything that is
Kutup's security, keys and encrypted API through two interfaces, so that
another app can run them on plain files. Kutup looks and behaves exactly as
before; its build never contains a plain implementation.

Checked against `c5b3a482` (after #485). Two PRs, each reviewable alone,
agreed in the thread (2026-12-08); `DocumentStore` first:

- **3d. The file page and `DocumentStore`:** loading, saving, versions,
  thumbnails and embedded pictures; `FileEditorPage` reads files, folders,
  sharing and the session only through `DriveSource` and `SessionSource`.
- **3e. `CollabCrypto`:** frames, the sender check, the device and the socket.
  `openCollabSession` takes it too, so Maps' place lists pass Kutup's.
- **3f. The file page's chrome** (found while building 3e): the logo, the back
  button and the account's theme come from the app, as the screens' frame does.

`CollabTransport`, `logPosition`, `connectivity`, `snapshot`'s trigger, the
viewers, the thumbnail drawing in `thumbnails/make`, and the editors' UI stay as
they are: none of them reaches Kutup's crypto.

### Where the editors touch Kutup's security today

| Today | Used by | Goes to |
|---|---|---|
| `drive-core/keyring` (`fileKeyAt`, `currentContentOf`, `versionContentOf`, `originalContentOf`), `rekeyFile`, the `SnapshotTarget` built in `FileEditorPage` | the page, all editors | `DocumentStore.open` (an opaque `OpenDocument`) |
| `content.ts` (`currentContent`, `contentAt`, `versionToOpen`), `snapshots.loadVersionBytes`, the note's newest `yjs` version in `session.ts` | the page, text session | `DocumentStore.load*` |
| `snapshots.saveSnapshot` / `saveFileVersion` (`sealDriveFile`, `commitNextMetadata`, `createVersion`), `stateCommitter` + `encryptSnapshot` in `session.ts`, `claimSeed` | office, whiteboard, text session, Maps, Pass | `DocumentStore.saveFile` / `saveState` / `claimSeed`; for `openCollabSession`, `CollabStates` |
| `collab/api` `listVersions`, `patchVersion`, `deleteVersion` | history panel, `VersionRow`, the page | `DocumentStore.versions` / `labelVersion` / `deleteVersion` |
| `storeThumbnails` + `enqueueThumbnail` (`sealThumbnailV1`) | the page, note scheduler | `DocumentStore.storeThumbnails` |
| `whiteboardAssets` `uploadAsset` / `fetchAsset`; `noteImages` (`kutup:asset/<id>`) | whiteboard, notes | `DocumentStore.assets` (notes' pictures are built on it) |
| `useFolders`, `useFolderFiles`, `useSharedFiles`, `useRenameFile`, `openPlayback`, `downloadFile`, `isNameTaken`, `FileShareDialog` + `shareRole`, `appFor` redirects | the page | `DriveSource` (all exist since PR 1–3a) |
| `IdentityBanner`, `VerifyPersonButton`, `folderOwnerClaim`, `personOf` | the page's header | a `FileHeaderBanner` slot on `DriveSource`, beside `DetailsBanner` (Kutup's as today; null elsewhere) |
| `useRequiredSession` (username, colour, accountId), `useCursorColor` (`PATCH /account`) | all editors | `SessionSource.usePresence` / `setCursorColor` (3e) |
| `encryptCollabFrame` / `openCollabFrame(AtGeneration)`, `SenderCheck` + `accountAuthorityVerdict` + `accountNameOfKey`, `currentDevice` / `replaceRefusedDevice` / `stillListed` / `deviceRefused`, `collabSocketUrl` (device tickets), `randomSenderSeqPrefix`, `localBase` | office, whiteboard, `openCollabSession` (text, Maps) | `CollabCrypto` (3e) |
| `api.get('/auth/settings')` in `useLiveEditingBlocked` | the page | `DocumentStore.reachable` (3e) |
| `getAppDirectory().editor` (OnlyOffice's origin) | `OfficeEditor` | `DocumentStore.officeOrigin` |

### 3d: `DocumentStore`

In `@kutup/editors/store` (types only, like `@kutup/drive-source/source`),
given once at the top with `DocumentStoreProvider`. As with the screens, the
store receives back the objects it made and narrows them.

```ts
/** A file opened for editing: what the store needs to load and save it (Kutup: keys, generation, metadata target, relay base). Opaque to the editors. */
export interface OpenDocument {
  readonly fileId: string
  readonly readOnly: boolean
  /** Earlier versions can be deleted from the history (Kutup: files on this server). */
  readonly mayDeleteVersions: boolean
}

/** What a file holds and where it came from: the version and log position a whole-file session starts at. */
export interface DocumentContent { bytes: Uint8Array; base: SessionBase }

export interface DocumentStore {
  /** Prepares a file for editing or viewing (Kutup: its keys; a file its folder rotated past is re-keyed first and comes back as `rekeyed`). */
  open(folder: FolderView, file: FileView, opts: { editor: boolean; readOnly: boolean }): Promise<OpenDocument | 'undecryptable' | 'waitingForOwner' | { rekeyed: FileView }>

  /** Its current content: the newest version, or the original. */
  loadCurrent(doc: OpenDocument): Promise<DocumentContent>
  /** A version's content (null: the original). */
  loadAt(doc: OpenDocument, versionId: string | null): Promise<DocumentContent>
  /** The file as stored, before any saved state: what a never-edited note starts from. */
  loadFile(doc: OpenDocument): Promise<Uint8Array>
  /** A note's saved states, for its collaboration session (`CollabStates`, below). */
  states(doc: OpenDocument): CollabStates

  /** A whole file as a new version. `basedOn`: refused with the store's conflict error if the file moved on. */
  saveFile(doc: OpenDocument, bytes: Uint8Array, opts: FileVersionOptions): Promise<{ id: string; seqAtSnapshot: number }>

  versions(doc: OpenDocument): Promise<DocumentVersion[]>
  labelVersion(doc: OpenDocument, versionId: string, patch: { label?: string; keepForever?: boolean }): Promise<DocumentVersion>
  deleteVersion(doc: OpenDocument, versionId: string): Promise<void>

  /** Stores the thumbnails drawn from a saved version; `draw` runs when the store gets to it (Kutup: queued per file, sealed). */
  storeThumbnails(doc: OpenDocument, versionId: string, draw: () => Promise<MadeThumbnails | null>): void

  /** A file's own pictures, by id: a whiteboard's (Excalidraw's file id) and a note's (`kutup:asset/<id>` in its Markdown). */
  assets: {
    put(doc: OpenDocument, assetId: string, bytes: Uint8Array): Promise<void>
    get(doc: OpenDocument, assetId: string): Promise<Uint8Array>
  }

  /** After a save: refresh what shows the file (Kutup: the folder's listing). */
  saved(doc: OpenDocument): void
  /** Over quota (Kutup: `QuotaExceededError`): autosave stops and says so. */
  isQuotaExceeded(error: unknown): boolean
  /** OnlyOffice's origin (Kutup: `editor.<domain>`); null: office files are not opened here. */
  readonly officeOrigin: string | null
}
```

The store is about content only: loading, saving, versions and assets. Who
shared the folder is the source's concern, so the header's banner is a
`DriveSource` slot beside `DetailsBanner`:

```ts
/** Someone else's file, in the file page's header: `title` beside its name (Kutup: Verify), `below` under the header (Kutup: the identity warnings). Null for none. */
FileHeaderBanner: ComponentType<{ folder: FolderView; file: FileView; place: 'title' | 'below' }> | null
```

- **The page.** `FileEditorPage` gets its folder and file from
  `DriveSource.useFolders` / `useFolderFiles` / `useSharedFiles` (a file
  shared by itself keeps its route), plays media with `openPlayback`,
  renames with `useRenameFile`, downloads with `downloadFile`, shares with
  `ShareDialog` and `mayShare`, and redirects with `fileAddress` (a `url`
  address is left for). Who may rename comes from `SessionSource.accountId`
  and the views, as in the screens.
- **Note links** (`text/links`): the `[[` picker, the switcher (Ctrl/Cmd+O),
  link chips and embedded pictures go through an `ItemLookup`
  (`find(query, {limit, kinds})`, `resolve(ids)`) built on the source's
  search: over `useSearchIndex` and `useSharedFiles` where the source has an
  index (Kutup: as today, loaded only once a note has a link or the picker
  opens), or on its server (`findItems` and `itemsById`, beside `useSearch`).
  Linked items open at `fileAddress`; pictures are read with `read`.
- **Pass** keeps `saveFileVersion` and `loadVersionBytes` exactly as they
  are (agreed): Pass's vault code does not move with the editors. Kutup's
  store calls them.
- **Kutup's implementation** is `@kutup/editors/kutupStore`: today's
  `content.ts`, `snapshots.ts`, keyring calls, thumbnail queue and assets,
  moved, not rewritten. Drive and Office pass it next to Kutup's
  `DriveSource` (from `@kutup/drive-kutup`, below). The home app never imports that entry point, so none of it
  is in its bundle (as libsodium left it in 3a).
- **Presence** (the name and colour peers see) stays on Kutup's session in
  3d and moves with `CollabCrypto` in 3e: the account's colour can be unset,
  and Office and the whiteboard use it as it is, so it moves with the code
  that reads it.

#### Notes and place lists: `CollabStates`

`openCollabSession` (notes, code files, Maps' place lists) loads the newest
saved state, saves through `SnapshotTrigger` and claims the seed itself. It
takes those as an interface in `@kutup/collab/states`, bound to one file
when it is built, so it carries no keys, generations or base:

```ts
export interface CollabStates {
  /** The newest saved state and the log position it covers; null when never saved. */
  loadState(): Promise<{ state: Uint8Array; seq: number } | null>
  /** A saved version's state (a restore). */
  loadStateAt(versionId: string): Promise<Uint8Array>
  /**
   * Stores `state` as a new version. `position` is the log position the state
   * covers: every frame through `position.seq` is in it, and the server trims
   * its log to that point (Kutup: with the file's next metadata naming the
   * state, `commitState`). A position past what the state holds drops the
   * frames in between for good.
   */
  saveState(state: Uint8Array, opts: { label?: string; keepForever?: boolean; position: { seq: number; docKeyId: number } }): Promise<{ id: string; seqAtSnapshot: number }>
  /** The newest version's id (a named save of unchanged content names it); null when there is none. */
  newestVersionId(): Promise<string | null>
  labelVersion(versionId: string, patch: { label: string; keepForever: boolean }): Promise<void>
  /** True only for the first tab to ask, on a file never saved. */
  claimSeed(): Promise<boolean>
  /** Whether a failed save means the storage is full (autosave stops and says so). */
  isQuotaExceeded(error: unknown): boolean
}
```

`SnapshotTrigger` calls `saveState` in place of `encryptSnapshot`,
`createVersion` and `commitState`. Kutup's implementation,
`@kutup/collab/kutupStates`, is today's code from `session.ts` and
`snapshot.ts`, moved, bound to a file (its keys, base and `stateCommitter`).
Maps builds it for a place list; the editors get theirs from the store
(`DocumentStore.states(doc)`).

Tests: the page against a fake store and sources (opens each kind, saves,
restores, a conflict, over quota, read-only); Kutup's store against today's
requests byte for byte (`snapshots`, `content`, thumbnails, assets, note
images); `kutupStates.saveState` sends the same `createVersion` and
`commitState` requests as today's `SnapshotTrigger`, byte for byte; the seed
race test runs against `kutupStates.claimSeed`. Office specs 04 and 19 and the
Drive suite pass unchanged before merging.

#### Changed while building 3d

- `DocumentStore.states(doc)` hands the note's `CollabStates` over whole, in
  place of separate `loadState` / `saveState` / `claimSeed`; `loadFile` is
  the seed of a never-edited note (the file as stored).
- `noteImages` is not on the store: a note's pictures are built on
  `assets` (`text/noteImages`), and `kutup:asset/<id>` stays the editors'
  Markdown, whatever stores the bytes.
- `storeThumbnails` takes the drawing lazily, so Kutup's queue draws when it
  gets to the file (as the page did).
- `OpenDocument.mayDeleteVersions` replaces the history's `!base` check.
- Live editing still seals with Kutup's keys until 3e: the page reads them
  from Kutup's document with `kutupCollab(doc)` (`@kutup/editors/kutupStore`),
  the one seam 3e removes. `useLiveEditingBlocked` and `useCursorColor` stay
  for 3e too.
- `OfficeEditor` takes `officeOrigin` as a prop (the page passes the store's;
  the public page passes the editor app's).
- `FileRoute` takes the app's file page (`page`), which the app loads lazily
  with its store, so the store is not in the app's first load (as the page
  was not).
- Office mounts Kutup's `DriveSource` and `SessionSource` for the page, and
  loads `@kutup/drive-screens`' and `@kutup/drive-kutup`'s strings (its share
  dialogs). Office's not-found page was a copy of drive-screens': it uses
  that one, and its two strings go.
- `SnapshotTrigger` reads the log position when it encodes the state (it read
  it after sealing, which could claim frames the state did not hold).
- **Note links, as planned, plus what the plan left out.** A source that
  searches on its server cannot hand the browser every name, and links need
  their items by id: that branch of `SearchCapability` gains `findItems` and
  `itemsById` (both answer `SearchHitView`s). The note editor reads only
  `ItemLookup`; Kutup's index lookup (`useDriveIndex`) moves to
  `@kutup/drive-kutup` with the source that uses it. `CommandPalette` takes
  `search` beside `items`, so the switcher asks as you type. The switcher
  keeps what it did: a word may be in an item's location ("trips report"
  finds a report in Trips), and files come before folders before the list
  is cut (`inLocation` and `filesFirst`, which a server's `findItems` gets
  too). A link's id is
  the source's own: letters, digits, `-` and `_`, up to 64, matched without
  case (Kutup's UUIDs as before). The version name dialog asks
  `DriveSource.isNameTaken`. Browser spec 249 covers `[[`, a link chip and
  the switcher (none did).
- A file opened in the wrong app goes to `DriveSource.fileAddress`, keeping
  `from` only where that address carries one.

### Before 3d: Kutup's sources in `@kutup/drive-kutup`

The file page reads through `DriveSource`, and Office mounts it too, but
Kutup's source lives in `apps/drive/src/source`, which Office cannot import.
A move-only PR first: `kutupDriveSource`, `kutupSessionSource`,
`kutupPublicSource` and `source/kutup/` go to `@kutup/drive-kutup` with their
tests, unchanged. Their strings (sharing dialogs, upload, copy and move
toasts, the signature banner) move verbatim from Drive's locales to the
package's own `locales/{en,tr}.json`, which the app loads as it loads
`@kutup/drive-screens`'. Nothing in the bundle differs but the import paths.

### 3e: `CollabCrypto`

In `@kutup/collab/crypto` (types), so `openCollabSession` and Maps can take it
without the editors. Like `CollabStates`, an implementation is bound to one
file when it is made; the editors get theirs from `DocumentStore.crypto(doc)`.

```ts
/** This tab as a sender: a device of an account, as the room's peer list names it. */
export interface CollabSender {
  readonly account: string
  readonly deviceId: number
}

export interface CollabCrypto {
  /** This tab's sender. Throws what `isDeviceLimit` recognises when none can be added. */
  sender(): Promise<CollabSender>
  isDeviceLimit(error: unknown): boolean
  /** The relay keeps refusing `sender`: null while it still stands; otherwise it is dropped, and `next` gives another. */
  refused(sender: CollabSender): Promise<{ next(): Promise<CollabSender | null> } | null>
  /** Asked on every connect (Kutup: a one-use device ticket). */
  socketUrl(sender: CollabSender): Promise<string>
  seal(sender: CollabSender, frame: { kind: number; plaintext: Uint8Array; sequence: bigint; docKeyId: number }): Promise<Uint8Array>
  /** `anyGeneration`: frames from before a re-key (a note's log); otherwise only the current key. */
  open(delivered: Uint8Array, opts: { anyGeneration: boolean }): Promise<OpenedFrame>
  /** Kutup: `SenderCheck` with identity pins and key names; the editors only see its verdicts. */
  senders(callbacks: SenderCallbacks): SenderVerifier
}
```

`OpenedFrame` is today's minus what only the sealing knows: `{ sender,
deviceId, kind, sequence, plaintext }`. `SenderVerifier` is `SenderCheck`'s
`verify`, `whenTrusted` and `close`, unchanged (`SenderCheck` implements it;
`FrameVerdict` and `SenderRefusal` move to `crypto`, `senders` re-exports
them). Kutup's implementation (`@kutup/collab/kutupCrypto`) is today's calls,
moved; Maps passes it to `openCollabSession`.

Presence identity goes on `SessionSource`: `usePresence(): { name, color }`
(the colour the person chose, null until they do) and `setCursorColor(hex)`
(rejects when the save fails; Kutup's rolls the session back, as
`useCursorColor` did). The note and whiteboard editors read it from the
session source; `OfficeEditor` is given `presence` and `collab` as props,
because a public link's page renders it without a session source.

#### Changed while building 3e

- **Bound to a file, not given `doc`.** `@kutup/collab` sits below the
  editors and can't open an `OpenDocument`, so `kutupCrypto({ fileId, base,
  fileKey, keyGeneration, fileKeyAt, authority, name })` is made per file,
  as `kutupStates` is; `seal`, `open` and `socketUrl` take no document.
- **`CollabSender` is `{ account, deviceId: number }`,** not `{ deviceId:
  string }`: the relay's peer list, Office's `oo-self` and the whiteboard's
  cursors key peers on the account and the numeric device id (`peerKey`), and
  a home relay speaks the same protocol.
- **`refused` returns a replacement or null** instead of `'replaced' |
  'removed'`: the note and whiteboard editors take `next()` (today's
  `replaceRefusedDevice`), Office stops on a non-null answer (today's
  `stillListed` + `deviceRefused`). Each makes the calls it made before.
- **`reachable` is on `DocumentStore`,** not here: the page asks it before
  any document's crypto exists.
- **`sequencePrefix` stays a plain function** (`randomSenderSeqPrefix` in
  `identity`): it is the relay protocol's sequence scheme, the same for any
  implementation.
- **`seedClientId(content)` is on `CollabCrypto`** (found mounting the page on
  another store): the Yjs client id of a file's first content
  (`deterministicSeed`) is a hash in kutup-crypto's suite, loaded from its
  WASM, which another server's page does not have. Every peer of a file goes
  through the same store's crypto, so it stays the same on each; Kutup's is
  `yjsSeedClientId(fileId, content)` as before, and the seed vectors that
  kutup-collab checks against are unchanged.
- **The relay socket of an office document or whiteboard on another server**
  now goes through that file's route, as a note's socket, its saved states,
  versions and pictures already did (Office and the whiteboard used
  `localBase(fileId)`). Such files are view-only across servers today
  (docs/plans/drive-file-sharing.md), so a live viewer's socket changes route;
  nothing else does. For review: keep it, or keep the local route.

Tests: `openCollabSession` against a fake `CollabCrypto` over an in-memory
relay (two tabs co-edit, a forged frame is dropped, the device limit, a
refused socket and a sender that still stands); `kutupCrypto` against
`cryptoFrame`, `currentDevice`, `socketUrl` and `SenderCheck`, call by call;
Kutup's presence and colour save; the page gives Office the store's crypto
and who is editing. The Office and whiteboard editors are not unit-tested
over a fake crypto (OnlyOffice's frame and Excalidraw need a browser); their
browser specs run on Kutup's: Office specs 04 and 19, the Drive, Office and
Office-docs suites. There is no browser spec for Maps' place lists; their
unit tests run.

### 3f: the file page's chrome

After 3e the file page reads its data through `DriveSource`, `SessionSource`,
`DocumentStore` and `CollabCrypto`, but three things in it are still Kutup's
app around it: `useAccountUiPreferences()` (the account's theme and language,
from Kutup's API), the back button (Drive or Office by `?from=`, the other
app's page through `appUrl`) and `KutupLogo`. Like the Drive screens' frame,
which is a prop of `DriveRoutes` and not part of a source (PR 2), they become
the app's, given to the page:

```ts
// @kutup/editors/fileChrome
export type FileBack = ({ to: string } | { href: string }) & {
  label: string      // the header's back button, said aloud: "Back to Reports"
  shortLabel: string // on a page that cannot open the file: "Back to Drive"
}
export interface FileChrome {
  Logo: ComponentType<{ className?: string }>
  useBack: (folder: FolderView | undefined) => FileBack // a hook
}

<FileEditorPage shared={shared} chrome={kutupFileChrome} />
```

- **Kutup's chrome** is `@kutup/drive-kutup/kutupFileChrome`: today's `useBack`
  and `BackLink` choice (a route within this app, `appUrl` to the other) and
  the logo, moved from the page unchanged. Its three strings (`file.backTo`,
  `backToDrive`, `backToOffice`) move verbatim from the editors' locales to
  `@kutup/drive-kutup`'s, which Drive and Office both load.
- **`useAccountUiPreferences()`** moves to the two places that mount the page,
  Drive's and Office's `FilePage`, before anything else as today.
- Nothing else in the page changes: the same DOM, the same links.

Tests: the page shows the chrome's mark and both back buttons
(`FileEditorPage.test.tsx`); the locales check of `@kutup/drive-kutup` covers
the moved strings.

### Before 3d: a restored whiteboard resets the other tabs

Found while mapping the editors and confirmed from the code in the thread
(not reproduced). After a restore, Office reconnects with a `base` claim
with `reset: true`; the server's `claim_base` resets the room and the other
tabs reopen. `WhiteboardEditor` only listens for a reset: it never claims a
base, so `FileEditorPage`'s `resetBase` goes nowhere, and nothing in the
server's restore path resets the room by itself. Another open tab keeps
drawing on the old elements, and its next whole-element ops can bring them
back over the restored version.

Its own small PR, before 3d, so the fix moves with the code:
`WhiteboardEditor` takes `resetBase` and claims the base with `reset` on its
first connect, as `OfficeEditor` does (a ref cleared after one use);
`dispatch.tsx` passes it through; a two-tab browser test restores in one tab
and sees the other reopen on the restored version.

### Questions for review

Answered in the thread (2026-12-08):

1. Two PRs, `DocumentStore` first; Pass unchanged; the whiteboard fix first
   (#493).
2. Entry points: the types in `@kutup/editors/store` and
   `@kutup/collab/crypto`; Kutup's implementations in
   `@kutup/editors/kutupStore` and `@kutup/collab/kutupCrypto` (flat names,
   like `kutupSource.ts`).
3. `FileHeaderBanner` is a `DriveSource` slot beside `DetailsBanner`: who
   shared the folder is the source's concern, and the store stays free of
   identity.
4. Kutup's sources move to `@kutup/drive-kutup` before 3d, with their strings.
5. `openCollabSession` takes `CollabStates`, bound to a file; Maps and the
   editors each build their own.

## Review

Questions 1–4 of the first draft were answered on #458 (2026-11-26); the
answers are folded in above.
