# Drive: previews of office files at upload (proposal)

Status: **approved 2026-12-15** (the user: "yes do both"), **built** (#507, live 2026-12-15). Follows
[`drive-thumbnails.md`](drive-thumbnails.md), phase D.

## The gap

Drive draws every preview in the browser, from plaintext only the browser
has. For office files (`.docx`, `.xlsx`, `.pptx`) phase D draws page one
when someone presses **Save** in Office: the editor sandbox prints the
document, x2t turns the print into a PDF, and PDF.js draws its first page.
Nothing else can lay an office document out, so a file that is only
uploaded never gets a preview: its card is an icon and Quick Look has
nothing to show. On kutup.dev that is most office files (reported
2026-12-15: "some previews don't show", Drive, documents, mixed).

## The fix

Draw it the same way, without a person opening the file: a hidden,
read-only editor sandbox prints page one.

- **When:** right after an upload or a new version from Drive
  (`thumbnailAfterUpload`), and as backfill for office files on screen that
  have none (`backfill`), by the same rules as other backfill: the uploader
  or a manager of the folder, never on a data-saving connection, one file at
  a time, each file once per tab, and only office files of 20 MB or less.
- **How:** the Drive tab mounts one hidden `OfficeEditor` with
  `live={false}` and `readOnly` — no collaboration session, no socket, no
  keys handed over — opened from the plaintext bytes Drive already holds,
  asks it for `thumbnailPdf()` once the document is laid out, and closes
  it. The PDF goes through the existing PDF path (`renderPdfFirstPageV1`,
  `thumbnailsOfPicture`, `storeThumbnails`): the same sizes, encryption and
  quota rules as every thumbnail. A spreadsheet prints with gridlines, as
  phase D does.
- **One at a time, with a limit:** the queue (`enqueueThumbnail`) already
  runs one job at a time; an office job that has not finished in 60 s is
  dropped, its frame removed, and not retried in that tab.
- **Cost:** the OnlyOffice runtime (several MB) is fetched once per browser
  and cached like Office's; nothing loads unless an office file needs a
  preview.

## The policy change

Today only Office may frame the editor sandbox: its `frame-ancestors`
names Office, and only Office's `frame-src` names it
(`frontend/docker/40-kutup-hosts.sh`; `docs/architecture.md`). Drive gets
the same right: the sandbox's `frame-ancestors` adds Drive's origin and
Drive's `frame-src` adds the sandbox's.

Why this is safe: the sandbox origin holds no session, no keys and no API
(`/api/` there answers 404); it sees only the document the embedding page
hands it, which Drive already has in plaintext. Drive frames it only for
this, hidden, read-only, and reads only its `thumbnail-result` messages,
from that origin and that frame. Photos does not need it (no office files)
and does not get it.

## Tests

- Unit: the office job's rules (who, size, once, the timeout).
- Browser: upload a `.docx` and an `.xlsx` in Drive; both get a picture on
  their cards without being opened in Office, and Quick Look shows it.
- The policy tests (the hosts script and the dev server's editor policy) with the new
  `frame-ancestors`/`frame-src` entries.

## Found while building: PDF.js could not start (2026-12-15)

The frontend's nginx served `.mjs` files as `application/octet-stream`
(the image's `mime.types` has no `.mjs`), and browsers refuse to run a
module script of that type. PDF.js's worker is `pdf.worker.min.mjs`, so
both its worker and its in-page fallback failed, and every preview drawn
with PDF.js silently fell back to the kind icon: PDFs at upload, and office
files on Save in Office as well. kutup.dev answered the same
(`drive.kutup.dev/assets/pdf.worker.min-*.mjs`, `application/octet-stream`).
`frontend/docker/nginx.conf` now maps `mjs` to `text/javascript`; spec 243
covers it end to end. This, more than the missing upload path, is why
"some previews don't show".
