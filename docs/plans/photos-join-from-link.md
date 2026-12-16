# Photos: join an album from its link (design)

Status: **approved 2026-12-16** (the user chose "the owner's client completes"):
it changes who vouches for a share. The Photos parity row "Join album from a
public link" ([`photos-parity.md`](photos-parity.md), Albums).

## What Ente does

A signed-in person who opens an album's public link sees **Join album**
(`web/apps/albums/src/public-album/access/hooks/use-join-album.ts`). Their
client seals the album key — which it has from the link — to their own
public key and sends it to `POST /collections/join-link`
(`server/pkg/controller/collections/share.go`, `JoinViaLink`). The server
checks the link is active, the access token is the link's, the link's
password JWT when it has one, and that the link allows joining
(`CanJoin()`); it then records an ordinary share with role **viewer**
(**collaborator** when the link collects uploads), and emails the owner.
From then on the album is in the person's own list, as if the owner had
shared it, and the owner can remove them like any other member.

## Why Kutup can't copy it as is

A Kutup share is an envelope the **sender** signs
(`crates/kutup-crypto/src/named_share.rs`): the recipient's client checks it
was sealed by the owner (or a manager) through their key binding and
identity pins, and a Drive envelope may never have sender = recipient
(`SELF_SHARES` is false for Drive; only a calendar's owner holds a copy of
their own). In Ente the joiner seals to themselves and the server is
trusted to say the owner allowed it. Done that way here, a server could
make anyone a "member" of any album whose key it can get a client to seal —
exactly what the signed envelopes rule out.

## Proposal: the owner's client completes the join

1. **The link says joining is allowed.** A new link setting, *People with
   the link can join* (off by default; Ente's default is on, but a
   permission that grows the member list should be the owner's choice).
   **Schema:** `drive_public_shares.allow_join boolean not null default
   false`, set by the owner as `allow_download` is.
2. **Asking to join.** A signed-in person on the link's page presses
   **Join album**. Their client proves it holds the link (the link's
   capability, and its password proof when it has one) and files a **join
   request**: `POST /api/v1/photos/albums/{id}/join-requests`. **Schema:** a
   `drive_join_requests` table (album, account, requested_at, link id),
   one open request per person, at most N per album per day (a site
   setting).
3. **The owner's client seals the share.** The next time the owner's (or a
   manager's) Photos or Drive is open, it reads open requests and seals the
   album key to each requester as an ordinary, signed share — role
   viewer — exactly as *Share* does now, then marks the request done. The
   joiner gets a normal named share: verified against the owner's key, in
   their album list, removable by the owner with the usual key rotation
   (`drive-share-revocation.md`).
4. **What the joiner sees meanwhile.** "Asked to join — the album appears in
   your Albums once the owner's Kutup confirms it" (usually seconds when
   the owner is online; otherwise their next visit). The link itself keeps
   working as before.
5. **The owner sees who joined** in the album's sharing dialog, as members
   added by link, and can turn joining off, which also drops open
   requests.

This keeps one rule — every share is signed by someone who holds the album —
at the cost of the join completing only when an owner's client is online.

## Alternatives

- **Ente's way** (joiner seals to themselves, server vouches): instant, but
  weakens the signed-share model; would need `SELF_SHARES` for Drive and a
  new "joined by link" trust level shown to the joiner. Not recommended.
- **Leave it out**: the link stays a link, and people the owner wants in
  are shared with by name. Smallest; the parity row becomes ➖.

## Tests

Server: the link checks (inactive, wrong capability, password, joining off),
rate limit, one open request per person, removal of requests when joining
is turned off. Web: the owner's client seals pending requests once and
skips people it can't verify. Browser: Bob opens Alice's link, asks to
join; Alice's Photos completes it; the album is in Bob's list; Alice
removes him and the key rotates.

## As built

- **Schema** (`20261220000000_photos_join_requests`):
  `drive_public_shares.allow_join` (default false) and
  `photos_join_requests` (album, account, link; one per person and album).
  The site setting `photos.join_requests_per_day` (20, per account; 0 turns
  joining off) bounds requests.
- **Server** (`crates/kutup-server/src/photos_join.rs`): the link setting,
  the requester's standing and request (checked as the link page is: up, not
  expired, its password proof), and the owner's list and removal; API in
  `docs/api.md`.
- **Photos**: the album link's settings offer *People with the link can
  join*; the link page shows **Join album** to a signed-in person (or **Sign
  in to join**, through the usual account sign-in and back), then *Asked to
  join* or *Open in your Albums*. The owner's Photos completes requests while
  open (`useCompleteJoinRequests`: at start, every minute and on focus) with
  `useShareFolder`, viewer only, and leaves a request whose person can't be
  verified for the owner to share by name.
- **Tests**: server live test (`albums_live.rs`,
  `people_with_an_album_link_ask_to_join_and_the_owner_completes_it`),
  unit (`joinRequests.test.ts`), browser spec 244.
- **Not in this change**: a request list in the share dialog (members added
  by link show as members), and declining a request from the owner's side
  other than turning joining off.
