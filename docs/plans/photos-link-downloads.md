# Album links: downloads off (proposal)

Status: **approved 2026-12-08** (album links only; the wording as proposed), **built** (see "As built"). The Photos parity list's gap 3
(docs/plans/photos-parity.md, "Link: downloads off, device limit").

## What the references do

- **Ente** (`apps/albums/src/public-album/`, `server/ente/public_collection.go`):
  an album link has `enableDownload` (default on), stored by the server with
  the link (`public_collection_tokens.enable_download`). With it off, the
  public album page and its viewer hide every download action (the album's
  ZIP, a photo's download, the viewer's menu); the photos are still fetched
  and shown in full. The server does not refuse anything: it is a switch for
  the page.
- **Proton** (Drive and Photos links): no such setting.
- Ente's links also have a device limit; it is not proposed here (see below).

## What it can and cannot do

The link holds the album's key, and the viewer's browser decrypts every photo
it shows. Anyone who can see a photo can save it (a screenshot, the browser's
developer tools). "Downloads off" asks the page not to offer saving; it does
not stop a determined viewer. The link settings say so in their own words, so
no owner believes otherwise.

## Proposal

- **Schema:** `drive_public_shares` gains `allow_download boolean NOT NULL
  DEFAULT true` (additive; existing links keep offering downloads). One
  migration, numbered above master and the open PRs when it is built.
- **API:** a route of its own beside the link's other settings
  (`PUT /api/v1/drive/public-links/:token/expiry` and `…/password` today):
  `PUT /api/v1/drive/public-links/:token/downloads` with `{ allowDownload }`,
  the owner only. The owner's link list and the public share info
  (`GET /api/v1/drive/public-links/:token`) return it. No route refuses
  content on it: viewing needs the content.
- **Where it is set:** `LinkSettingsDialog` (drive-ui), beside expiry and
  password, for **album links only** (Ente's), with the text: "Viewers can
  still save what they see; this only hides the download buttons."
- **Where it is honoured:** Photos' public album page (the album's download,
  the viewer's download and menu, right-click "Save image" left as the
  browser's own). Drive's and Office's public pages honour the flag too if a
  future dialog sets it on a folder or file link, so the field means the same
  everywhere.
- **Tests:** a live test (the flag stored, returned, default true, only the
  owner sets it), a unit test for the page's actions, and a browser spec (an
  album link with downloads off shows no download action; on, it does).

## Not proposed

- **Device limit** (Ente's `device_limit`): counting viewers needs the server
  to tell devices apart on an anonymous link (a cookie or fingerprint),
  which Kutup does not do for links. Left out unless asked for.
- **Server-side refusal:** impossible without breaking viewing, as above.

## Questions

1. Album links only (Ente's), or every link (folder and file links in Drive
   too, which Proton does not have)? Proposed: album links only.
2. The wording above, that downloads off only hides the buttons: as written,
   or stronger?

## Decisions (the user, 2026-12-08)

1. Album links only.
2. The wording as proposed.

## As built

- Migration `20261219000000_link_allow_download`: `drive_public_shares
  .allow_download boolean NOT NULL DEFAULT true`.
- `PUT /api/v1/drive/public-links/:token/downloads` (`link_settings.rs`),
  owner only; `GET …/:token` and the folder access list return
  `allowDownload`. File links' listing doesn't carry it (album links only).
- `LinkSettingsDialog` takes `downloads` (only Photos' album share dialog
  passes it): an "Offer downloads" switch with the decided wording, saved
  through `setLinkDownloads` with the other settings.
- Photos' public album viewer drops its download button when the link says
  so; the photos show as before.
- Tests: `albums_live` (default on, owner only, read by the page and the
  access list, content still served), `linkSettings.test.ts` (the request),
  spec 121 ("an album link's page offers downloads only while its owner
  allows them").
