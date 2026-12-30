# Drive: save a public link to Shared with me

Status: **planned** 2026-12-30. Item 10 of
[`drive-parity.md`](drive-parity.md). No schema change.

## What Proton does

A signed-in visitor of a public link has "Save for later"
(`sections/publicPage/BookmarkButton.tsx`). The link is kept as a bookmark,
its URL password encrypted to the account, and listed in Shared with me; it
opens the public page again and can be removed. Nothing is copied: when the
owner takes the link down, the bookmark leads nowhere.

## Kutup

The same: a saved link is a bookmark, not a share and not a copy. It gives
nobody new rights, and the owner is not told.

### Where it is kept

One record per link in the account-records store
([`account-records.md`](account-records.md)), a new scope `savedLinks`
(number 12), its own record purpose, covered by the account head and capped
by a site setting as every scope is. The id is `hashed_object` of the token,
so a link saved twice is one record.

The link's key opens what it shares, so the record is sealed under the
master key: the server sees that the account has some saved links and how
many, never which ones, their names or their keys. (It sees the token when
the link is opened, as for any visitor.)

`SavedLinkV1`, under the format rules (`v`, optional `min`, unknown fields
kept):

| Field | |
|---|---|
| `token` | the link's token |
| `key` | the link key, 32 bytes as base64 |
| `kind` | `collection` or `file` |
| `name` | what the list shows; the saver may change it later |
| `owner` | who shared it, as the page said (`alice@example.org`) |
| `savedAt` | UTC milliseconds |

A protected link's password is **not** kept: the page asks for it on each
visit, as it does now. It can be added as an optional field later.

### Getting it from the page to the account

The link's page runs without an account on purpose: it cannot reach account
calls, and a lint rule keeps it so. That stays. "Save to my Drive" puts what
the page knows in this tab's `sessionStorage` and goes to `/shared`; Drive's
signed-in part starts there as always (through the sign-in, if there is
none), takes the pending link out of the storage and asks "Save this link?"
with its name and owner. Only that button writes the record.

- The question is needed: anyone can make a page that looks like a link, and
  nothing goes in the account's records unasked.
- The pending link is removed as it is read, and dropped after an hour.
- It holds the link key, which this tab's address and history hold already.

### Shared with me

Saved links are rows in the list, marked as links ("Public link from
alice@…"). Opening one opens its page, key and all, where a link that is
gone, expired or blocked says so as today. The menu has Open, Copy link and
Remove from my Drive. Search finds them by name.

### Not in it

- Links on other Kutup servers: their page is on that server, where this
  account is not signed in. Pasting a link into Drive can add them later
  (the record would name the server).
- Album links: they open in Photos, which has its own way to join.

### Tests

Rust: the format's checks, round trip and kept fields, a vector for the
sealed record. Unit: the hand-over (read once, dropped when old or
malformed), the list. Browser (spec 256): a visitor without a session signs
in on the way and saves a link; a second save is the same row; it opens the
files; after the owner removes the link the row says so when opened; it is
removed. The server's copy is checked to hold neither name nor token.
