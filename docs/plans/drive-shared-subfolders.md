# Drive: sharing a folder shares what is in it

**Status:** approved (2026-12-25), all four slices built. Item 2 of
[`drive-parity.md`](drive-parity.md)'s gaps, widened: a public link *and* a
share with people both covered one folder's own files, never its subfolders,
and nothing in the dialogs said so.

## Why it is so today

A folder's key is sealed only for its owner, under their Drive root
(`CollectionKey = 1`). `parent_collection_id` is a place, not a key
relation, so someone who holds a folder's key can open nothing below it.
Access checks (`drive_collection_shares`, `drive_public_shares`) likewise
compare one folder's id.

## Proton Drive

Every node's key is sealed under its parent folder's key. A share or a link
opens one node, and whoever opens it walks down. The server checks that what
is asked for lies under the shared node. Every share covers the whole tree;
there is no choice.

## Design

**Keys.** A new envelope purpose, `ParentCollectionKey = 17`: a folder's key
sealed under its parent folder's key (object = the folder, parent = the
parent folder, epoch = the folder's key epoch, revision = the parent's). A
nullable column pair on `drive_collections` holds it with the parent's epoch.
The owner's own envelope stays, so nothing of theirs depends on the tree.
Top-level folders and albums have none.

**Who writes it.** The owner's client, in one place (`useKeepParentKeys`):
whenever its folder list shows an owned subfolder whose copy is missing or
under an older key of the parent, it writes that copy. That covers folders
made, moved or re-keyed anywhere (another app, the CLI) and those that exist
today, with no step in each of those requests. Additive: no wipe.

**Access.** The server lets a share or link read a folder when the folder is
the shared one or lies below it, live all the way up. One shared SQL
function replaces the separate one-folder checks, so no route is missed. A
link's routes gain a folder listing and take a folder id.

**Whose rights.** A person's rights on the shared folder hold below it. When
two shares cover a folder, the wider one counts. An upload quota is over all
the folders its share covers; with two shares, room in one is enough.

**Removing someone.** They hold every key below, so the whole tree is
re-keyed, as one folder is today (`drive-share-revocation.md`):

1. One transaction ends the access and re-keys the shared folder. The server
   serves the removed person nothing from that moment.
2. The folders below are marked and re-keyed in batches by the owner's
   client. A marked folder takes no new content until its key is new, and a
   client that was closed goes on at the next sign-in.

**Moving.** Into a shared folder: a confirmation names who gains access (not
those who open it already); if that can't be found out, nothing moves. The
server doesn't ask, so the CLI moves without one. Out of
one: the folder and its tree are re-keyed as above, because those people
hold its keys.

**Limits.** The re-key goes folder by folder, so it needs no batch size; one
request carries at most 500 copies, a bound on the request rather than a
limit anyone meets.

## Shares that exist today

They keep covering one folder until the owner says otherwise: opening
subfolders to people who were given one folder would disclose files nobody
chose to share. The share dialog shows "Subfolders not included · Include
them" on such a share or link. New shares and links cover everything below,
as Proton's do, and the dialog says so.

## Slices

1. **Keys and public links.** The envelope and vectors (Rust, WASM), the
   column, wraps on create, move and re-key, the access function, the link
   page with folders and breadcrumbs, tree re-key. Built (2026-12-28). The
   page has no "download all", so no ZIP of the tree either: a gap of its own.
2. **People on this server.** Shared folders open like your own; move
   confirmations; the existing-share switch in the people list. Built
   (2026-12-29): `kutup_folder_shares(folder, account)` decides every
   person's access; a folder's access list names who reaches it from above.
   Listings have the folders below only for clients that ask
   (`?below=true`), so older ones aren't shown folders they can't open.
3. **The CLI.** Built (2026-12-29), `crates/kutup-cli/src/folders.rs`: `ls`,
   `download`, `sync`, `upload` and the rest reach what is below a shared
   folder; new shares and links include it; the owner's CLI writes the copies
   and the new keys as the apps do, so an account without a browser works too.
   The server lists a folder whose copy is missing for now, without it:
   `kutup sync` leaves such a folder and all below it alone, where before a
   re-key would have looked like a deletion (and, with `--delete`, removed the
   files here).
4. **People on other servers.** Built (2026-12-29). A federated share carries
   `includeSubfolders` as the others do, and
   `kutup_federated_share_folders(share)` decides what it reaches.
   - The share stays one capability. A folder below is named beside it
     (`?folder=<id>`, in the signed query; `folderId` in an upload), and the
     owner's server checks it on every request. File routes find the folder
     from the file.
   - The recipient's server keeps nothing about the folders below: it relays
     their list, and the apps ask for it beside the folder list, so a slow or
     absent server never holds Drive up. Their ids are the other server's
     choice, so one that is already a folder here is left out.
   - Turning subfolders off for someone there marks the folders below for a
     new key, as for people here.
   - An upload from another server is now refused (`409`) while its folder
     waits for a new key. Before, it was accepted under the old one.
   - A server from before this answers the list with `404`: its shares open
     as the one folder.
   - In the CLI: `share folders`, and `--folder` on `share files`,
     `share download` and `share upload`.

Folders created by an editor inside someone else's folder are not in this
plan: the owner's envelope can't be made by them, so it needs its own design.

## Tests

- Vectors for the envelope; a wrap for another folder, parent or epoch must
  not open.
- Live tests: every read route from a link and a share, for a folder below,
  beside and above the shared one, and in the trash; a removed person at each
  step of the tree re-key; two shares over one folder; a move in and out.
- Browser: a link with folders three deep, with a password, in the strict
  CSP; interrupting a tree re-key and finishing it after a new sign-in.

## Decisions (2026-12-25: yes to all three)

1. Existing shares stay on one folder until the owner includes subfolders?
   (Recommended: yes.)
2. New shares always cover subfolders, without a choice, as Proton?
   (Recommended: yes.)
3. Links and people both, in the slices above? (Recommended: yes.)
