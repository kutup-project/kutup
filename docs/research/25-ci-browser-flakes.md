# 25. Browser specs that fail only on CI runners (December 2026)

Status: **investigation open**. The first step, a page-state line on every
failed test, is in place; causes and fixes follow from what it shows.

## What fails

Master's browser jobs (`Drive, Office and Chat browser specs`, `Mail browser
specs`, `Clean-browser Chat backup recovery`) failed on about half the master
runs from 2026-12-01 to 2026-12-18, each time on one or two tests, and
passed on a re-run of the failed jobs. Taken from the CI logs' `SENSITIVE E2E
CHECKPOINT … failure=` lines (25 master runs, both attempts):

| Spec : test line | Failures | Runs |
|---|---|---|
| `50-drive-unique-names.spec.ts:185` (rename onto a taken name) | 4 | 47074858802, 47826928218, 48305903694, 49787456040 (attempt 2) |
| `207-pass-new-vault-folder-keyfile.spec.ts:19` | 2 | 50287693064 (both attempts) |
| `121-photos-marks.spec.ts` (28, 113) | 2 | 49787456040, 50287693064 |
| `49-resumable-uploads.spec.ts:173` | 1 | 50287693064 |
| `190-stream-worker-stopped.spec.ts:12` (sign-in, `apps.ts:240`) | 1 | 50341040589 |
| `236-calendar-favicon-print`, `169-chat-account-identity`, `120-chat-attachment-waits`, `165-chat-group-link`, `38-chat-group-device-replaced` | 1 each | |

Each job runs one Playwright worker (`workers: 1`) next to the whole stack on
a standard 4-core `ubuntu-24.04` runner. Locally (agentic01) the failing
tests pass: spec 50's test 20 of 20 times, and 12 of 12 with Chromium's CPU
throttled 8× and three workers at once.

## Spec 50: what its diagnostic says

`renameItem` (`tests/e2e/fixtures/drive.ts`) prints a `DRIVE DIAGNOSTIC` line
when it fails. In both runs that printed one:

```
at=…:209 writes=folder:200 listingsAfter=folders:200,files:200,files:200 newShown=0 oldShown=0 unopened=0
at=…:206 writes=file:200   listingsAfter=folders:200,files:200,files:200 newShown=0 oldShown=0 unopened=0
```

The rename was accepted and the lists were fetched again, the dialog had
closed (`failure=drive.ts:98`, the step after `toBeHidden`), yet for 30
seconds no item button was found under either name, nor any unopened item.
So not one row was found by role, which points at the page rather than the
data:

- **a layer left hiding the page**: Radix's dialog and menu mark everything
  outside them `aria-hidden` and set `pointer-events: none` on the body; a
  dialog opened from a menu item (Rename is one) that leaves those behind
  hides every row from role queries; or
- **the list not drawn**: the Explorer draws only the rows its window
  virtualizer places on screen (`@kutup/ui/lib/shownRange`); a wrong scroll
  margin or row height would draw none.

Opening a folder or a file row is local crypto only (no request that could
fail on a busy runner), so a row failing to open does not explain it, and it
would show as an unopened item.

Spec 207 fails right after a Select closes and a dialog opens over another
dialog, the same kind of layering.

## Step 1: describe the page when a test fails

`tests/e2e/fixtures/test.ts` (every spec's `test`) now prints, for each page
still open when a test fails, one line of counts, safe for the sanitized
logs (hosts and numbers, no names or text):

```
E2E PAGE STATE at=<spec>:<line> host=<host> dialogs=1 menus=0 ariaHidden=28 radixHidden=5 inert=0 bodyPointer=none itemButtons=1 busy=0 alerts=0 hiddenDoc=visible
```

(That line is from a test made to fail with Drive's rename dialog open.) The
next failure on a runner tells the two causes apart: `radixHidden>0` or
`bodyPointer=none` with no dialog open is a layer left behind;
`itemButtons=0` with nothing hidden is a list not drawn.

## Spec 30 (trash): a race in the test, fixed 2026-12-23

Master run 51327843521 failed at `30-trash.spec.ts:37`: after "Delete
forever" and a reload the file was still in the trash
(`deletedStillListed=1`, no alert).

The test clicked the dialog's button, waited for the row to be gone, and
reloaded. While a dialog is open the rows behind it are `aria-hidden`, so a
role query counts none of them: the wait passed at once, and on a slow runner
the reload cancelled the `DELETE`. With that request delayed by 3 seconds the
old test fails every time with the same diagnostic line, and passes once it
waits for the dialog to close, which happens only after the server answered.

**Rule for specs:** after confirming in a dialog, wait for the dialog to close
(or for something that only the finished action shows) before checking that a
row is gone, and before a reload. `toHaveCount(0)` on a role query proves
nothing while a dialog is open.

## Specs 02 and 20: app bugs, fixed 2026-12-23

The rerun of 51327843521 passed Drive and failed at
`02-note-collaboration.spec.ts:81` (the first text not there exactly once) and
`20-whiteboard.spec.ts:36` (fewer than two versions in the history).

- **A new note could stay empty for good.** The server's `claim-seed` let one
  tab place a note's first text, and counted it as placed when the tab asked,
  not when it was sent. A tab closed in between left the note (or an uploaded
  text file) empty in the editor for everyone. Now every editor sends it while
  the log is empty and nothing is saved: the items are identical and merge.
  Notes already in that state fill in when next opened. Forced in spec 02 by a
  first tab whose socket never connects; it fails on the old build.
- **The history panel read its list once,** when opened. A version stored later,
  by the save under way, autosave or Ctrl+S, never appeared. It now reads the
  list again after each save.
- **Found beside them:** a named version asked for during an autosave was
  dropped without a word; edits made while a save was on its way did not count
  as unsaved; "Save and restore" restored even when the save had failed.
- **In the tests:** `noteText` took the hint of an empty note ("Start
  writing…") for its text, and `saveState` took the previous save's thumbnails
  for the new version. Either could also have failed these two specs, so the
  CI failures themselves are explained, not proven, by the app bugs.

`E2E PAGE STATE` never reached the CI logs until this change: the sanitized
reporter passes only the line kinds it knows, and this one was missing.

## 2026-12-28: an alias other than the one shown (spec 248, master e04bed94c)

The administrator's lookup found no account for an alias just made. The app's
bug, not the runner's: pressing Random also read the options again, and the
new answer's endings replaced the one on screen, so `Make alias` could make
another address than the preview had shown. The spec read the preview before
that answer came; it passed whenever the answer came first. The ending shown
now stays until the person picks another or it expires, and the spec waits
for the answer before it compares.

## Next

Read the first `E2E PAGE STATE` lines from master and fix the cause they
show, in the app if it is the app (a stuck layer would hit people on slow
phones too), with a spec that forces the timing. Playwright retries stay at
zero.

## Spec 38 (a repaired browser gets its group back): an app bug, fixed 2026-12-28

Master run 52307454133 (attempt 1): the group never appeared on the repaired
browser. Repeated locally with the browser's CPU slowed 6x and the reload at
varying moments, it failed 1 of 20 times, and the trace showed why: the new
device had read Alice's message and was asking the group's home for its state
when the page was reloaded. `recover_group` (`group_recover.rs`) records the
hour's try before it asks, so after the reload the same message, still
queued, found the try used up, and was dropped as an unknown group's. The
group stayed away until someone wrote again an hour later. Now only a try that
got its answer closes the hour; one cut short is made again, up to three
times (`group_recover_a_try_cut_short_is_made_again`).

## Spec 02 (several tabs in one note): the test, fixed 2026-12-28

Master run 52333588470: "run 2" and "3 tabs" failed with every tab live and
every tab missing the same piece of text (`tagsSeen=2/3`). The tabs typed one
after the other, each at the end of the note, without waiting for the one
before. When a tab starts before the last letter of the previous one has
arrived, its text goes in front of that letter: `<tab0 <tab1>>`. Modelled
with Yjs alone, holding back one letter, 97 of 200 runs end so, in every
copy alike and with no letter lost. That is how a shared text behaves when
two people type at one spot, so the app is right. Each tab now waits until it
shows the previous one's text whole.

**Rule for specs:** before typing where another tab has just typed, wait for
all of its text.

## Specs 47, 89 and 105: requests sent late, an app regression, fixed 2026-12-28

Master run 52358401375 failed at `47-drive-share-roles.spec.ts:118`,
`105-mail-composer-format.spec.ts:50` and `89-mail-appearance.spec.ts:145`,
and again at the same three lines when its failed jobs were run again. The
same lines twice is not chance: they had passed on every run before the
package updates of #525.

All three make a change and reload or leave the page at once. axios 1.20 sent
the request in the same turn. 1.23 first looks for an XSRF cookie through the
browser's asynchronous cookie store (`lib/adapters/xhr.js`), so a page left in
between never sends it: a change made just before closing or reloading a tab
could be lost. Kutup has no such cookie. `withXSRFToken = false`
(`@kutup/session/client`) skips the look-up, for the app's client and the
default instance; `clientSendsAtOnce.test.ts` holds it, with a cookie store
that never answers.

The specs had a weakness of their own: 47 and 105 waited for the "saved"
notice after two changes in a row, where the first one's notice answers for
the second, and 89 did not wait at all. They, and 91, now use `saves`
(`tests/e2e/fixtures/writes.ts`), which waits for the server's answer to that
very request.

**Rules:** before a reload or a navigation, a spec waits for the request
(`saves`), not for a notice. The same spec failing at the same line twice
after a package update is a finding about the package, not a flake.

## Spec 34 (disappearing messages): an app bug, fixed 2026-12-29

A local two-server run failed at `34-chat-backup-two-server-recovery.spec.ts:200`:
a message written right after choosing 30 seconds was still there on both
sides two minutes later. Its bubble had no countdown, so it had been sent
without a timer. A message takes the timer the conversation shows, and the
conversation shows a new one only once it was sent and read back; the other
side had it first, which is what the spec waits for. A message sent while the
timer is being set now waits for it and carries it, and is not sent if setting
it fails (`apps/chat/src/lib/timerChange.ts`).

## Spec 165 (group link): a toast over an open list, fixed 2026-12-29

Master run 52473883782 failed at `165-chat-group-link.spec.ts:68`, choosing an
option of the "who can use the link" list, with the list open
(`menus=1 radixHidden=10 bodyPointer=none`).

It is an app bug. Sonner puts its toasts above everything, and "Group picture
changed." sits in the bottom right corner, where that list opens when its box
is low in the panel. With the box scrolled there, `elementFromPoint` on the
option answered the toast, and the click waited about 4 seconds for the toast
to go (four of four tries). Under the pointer a toast's timer is paused, so
it does not go at all; that this is what used up the runner's 15 seconds is
the likely reading, not something its sanitized log can show.

Layers now, in `@kutup/ui`: dialogs and popovers 50 (the photo editor 60),
toasts 65, open lists and menus 70. Popovers stay with the dialogs, because a
dialog can open from one. The spec opens the list at that place and checks the
order.

## Spec 246 (booking pages): 2026-12-30, found and fixed 2026-12-31

Failed once on master (run 52773520463, #536): "Booking added to your
calendar" did not show within a minute of the request. It passed 12 of 12
locally on the same code, and the sanitized artifacts don't say more; the
server logged no failed request.

Reading the completer found two ways to be a minute or more late, both
fixed: coming back to the tab during a pass was ignored, so a request that
arrived after that pass had read the server waited for the next minute (the
test waited exactly one); and a pass that failed waited the same minute.
Also, a request that could not be deleted after its event was made lost the
notice. The spec now waits for any word about the booking first, so a next
failure's line tells a late one from a wrong one.

It failed again on run 52903883968 at the second line: a word about the
booking had shown, the expected one did not follow. Reproduced locally with
the browser slowed 6×: the event was made, the invitation sent, and the
notice shown for its few seconds, all right, while one look at the page took
5 to 10 seconds. The first line saw the notice as it left; the second came too
late. The spec now records the notices as they show.

The page was that busy because the week grid drew itself again five times,
about 300 ms each at normal speed. Each drawing made two date formatters for
each of its 336 half-hour slots (1.06 s of the 1.35 s spent there), and so did
every step of a drag. Formatters are now made once and the slots' names kept.

## Not a browser: the group avatar's live test across the weekly key change, fixed 2026-12-31

Master run 52861146513 failed in `chat_groups_live`
(`a_groups_avatar_is_uploaded_named_and_served`) at 23:58:41 UTC on a
Wednesday. A home's gateway config changes on Thursdays at 00:00 UTC and the
new one is served from 23:58
([research 23](23-group-gateway-weekly-hour.md)). The test fetched the config
once, waited 62 seconds for an upload to lapse, and by then the home's notary
named the new one. A client fetches the config again when a notary names
another; the test's client now does too, and checks that what it gets is newer
and named. The server and the clients were right.

## Spec 49 (Photos, an interrupted upload): an app bug, fixed 2026-12-31

Master runs 50287693064 and 52889344811 failed at
`49-resumable-uploads.spec.ts:173`: 120 seconds without a progress bar, no
dialog or alert on the page.

Photos' Upload button worked as soon as the account's Photos settings were
here, not the folders. Files chosen in between were dropped with a toast
("Your upload folder could not be made"). On a first visit that window is
longest, as the root folder is made then; the test uploads right after it
registers. Reproduced every time with the folder list held back 6 seconds.

Files now wait for the whole library, with a toast saying so, and then go:
the folders, and the photos too, since a photo chosen before the list was
here was not recognised as one the library already has and went up twice. The
same spec has the early upload as a test. The CI runs don't show the toast,
so that this is what failed there is very likely, not proven.

## Spec 254 (live updates): a test that did not wait, fixed 2026-12-31

Failed once locally: "first.txt" never showed in the open folder. The upload
panel said "In My files": the test gave the page its file right after the
click that opens "Team", before that folder was open, so it went to the one
that was. The spec now waits for the breadcrumb first, as others do.
