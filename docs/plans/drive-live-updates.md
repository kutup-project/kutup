# Drive: an open folder follows what others do

**Status:** built (2026-12-30). Item 6 of [`drive-parity.md`](drive-parity.md)'s
gaps: a folder left open never showed what someone else added, renamed, moved
or deleted in it until the page was left or reloaded.

## Proton Drive

The web app asks each open volume's event feed every 30 seconds, with an
event id as the cursor, and applies what it names to the list on screen
(`packages/drive/modules/busDriver`, `subscribeToFolderEvents.ts`,
`INTERVAL_EVENT_TIMER`).

## Design

The same rhythm, but the list itself is asked again, with a tag.

- **Server:** `GET /drive/collections` and `GET /drive/collections/{id}/files`
  answer with an `ETag`, the SHA-256 of the body (`conditional.rs`). A request
  naming it in `If-None-Match` gets `304` and no body while nothing changed.
- **Web:** `getList` (`drive-core/src/listings.ts`) keeps the last rows and tag
  of up to 32 lists. The open folder's files and the folder tree are asked
  again every 30 seconds while the page is in view, and at once when it comes
  back into view after longer than that. After a `304` nothing is opened or
  drawn again; after a change, only rows that are new or different are opened.
- **A folder on another server** is asked every 2 minutes and always answered
  whole: each request goes on to that server.
- **A refresh that fails** leaves the list on screen (it used to be replaced by
  the error); the next one tries again. Items that went leave the selection.

## Why not the change feed

[`../sync-feeds.md`](../sync-feeds.md)'s feed was the plan: a transaction id
on every row, triggers and tombstones. It answers "what changed since I last
looked" for a client that keeps a *copy*. A folder on screen needs only "is
this still the list", and here that has two answers a feed would find hard:

- One folder has many readers, and what each may see changes with shares made
  or ended above it. A feed goes by owner, and would need a mark for every
  reader at every such change.
- A row also shows things from other tables (thumbnails, share marks, keys to
  renew). Each would need its trigger, and a forgotten one is a change nobody
  sees. The tag is the hash of the answer, so nothing can be forgotten.

The cost is that the server reads the list for each question, as it does for
opening the folder; only sending and opening it is saved. When Drive keeps an
offline copy, that copy uses the feed.

## Not covered

Photos, Shared with me's single files, the trash and search refresh as
before. A file open in an editor has its own live connection.
