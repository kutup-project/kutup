# Drive: a share is an invitation

**Status:** approved 2026-12-29; both slices built. Item 7 of [`drive-parity.md`](drive-parity.md)'s gaps.

## Before this

A folder or file shared with someone on this server appears in their "Shared
with me" at once. Nothing tells them, they are not asked, and they cannot
take it off their list either: Leave exists only for shares from another
server and for albums. Someone on another server is already asked (they add
an invite link).

## Proton Drive

- Every share with a person is an invitation until they accept it
  (`drive/v2/shares/invitations/{id}/accept`, `/reject`).
- Waiting invitations stand above the rest in "Shared with me", with Accept
  and Decline (`sections/sharedWith/`), and are counted in the sidebar.
  Decline asks first.
- An email tells the person. The item's name and the sharer's message can be
  in it, and then Proton's server reads them.

## Design

**State.** `accepted_at` on `drive_collection_shares` and
`drive_file_shares`; empty means waiting. Rows that exist when the migration
runs count as accepted, so nothing anyone uses goes away. Additive: no wipe.

**Access.** A waiting share opens nothing: no files, uploads, live editing,
or search. Folders are decided in `kutup_folder_shares` and
`kutup_shared_folders`; the checks written out in single queries read the
views `drive_open_collection_shares` and `drive_open_file_shares`, which hold
accepted shares only, so no route is missed. The
person sees who shared, the item's name (sealed for them, opened in their
browser) and what they would be allowed to do.

**Keys.** The envelope is made when sharing, as now, so the owner need not be
online when the person accepts. A new folder or file key is sealed for
waiting people too. Declining removes the share, and so does **Leave**, which
folders and files shared on this server get with this. The server then
answers that person nothing more; the key itself is not changed, as when
someone leaves an album. An owner who wants a new key removes the person
themselves, which already makes one.

**Who it is from** is shown by address, not by the name the sharer chose for
themselves: anyone can invite anyone, and a chosen name could pass for
someone else's. Names and pictures come once it is accepted; the invited
person's own profile key is not sent to the sharer before that either.

**The owner** sees "Waiting" beside the person in the sharing dialog, may
change the role or take the invitation back, and is not told of a decline:
the person is simply no longer in the list.

**Shared albums** use the same table, so Photos gets the same Accept and
Decline. Joining an album through its link is itself the acceptance.

**The notice.**
1. In Drive and Photos: a count on "Shared with me" and the waiting items on
   top. Refreshed when the window is looked at again.
2. A browser notification, for those who turn it on: "ayse shared something
   with you". The push is encrypted to the browser (as Calendar's reminders
   are). The name is not in it, because the server does not know it. Turned
   on in Drive's settings; a click opens "Shared with me", or Photos for an
   album. One person's shares notify at most once a minute
   (`drive.share_notice_interval_seconds`), so sharing and taking back can't
   be used to pester someone. An open Drive shows the invitation at once.
3. An email comes with system emails (roadmap, "System emails through
   Kutup's Stalwart"), also without the name.

**CLI.** `share invitations`, `share accept <id>`, `share decline <id>`,
`share leave <id>`.

## Slices

1. Server and web, Drive and Photos: waiting, accept, decline, leave, the count,
   "Waiting" for the owner. The CLI commands are in it too: without them
   someone who only uses the CLI could no longer open a new share.
2. Browser notifications for Drive.

## Not in it

A message with the invitation (needs a new sealed field), inviting people
without an account, and a notice from another server (it would need a new
server-to-server request; the invite link stays).
