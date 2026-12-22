# Calendar side panel in Mail and Drive

Status: **approved 2026-12-22**: the user chose (A), Proton's (the
real Calendar app in a panel). The Calendar parity row "calendar beside Mail
and Drive".

## Proton

`packages/components/components/drawer/` (`DrawerApp.tsx`,
`DrawerSidebar.tsx`), `packages/shared/lib/drawer/` (`helpers.ts`,
`interfaces.ts`, `calendar.ts`):

- A narrow rail on the right edge of Mail and Drive with app buttons; the
  Calendar button opens a panel (`<aside class="drawer-app">`) holding the
  Calendar app in an iframe (`title="Calendar side panel"`), the parent's
  `?drawer` URL, hidden on phones.
- Parent and child talk with `postMessage`, origins checked
  (`isAuthorizedDrawerUrl`): `READY`, `SESSION` (the parent hands the child
  its session), `API_REQUEST`/`API_RESPONSE`, `CLOSE`, `SHOW`,
  `UPDATE_THEME`, `CHILD_URL_UPDATE`, `CALENDAR_OPEN_EVENT`, and Mail-only
  events for the invitation widget.

## Kutup

1. **The rail and panel** (a shared `@kutup/ui` component, used by Mail and
   Drive): a Calendar button at the right edge; the panel is 380 px wide,
   the iframe `calendar.<domain>/?panel=1`, remembered open or closed per
   app; hidden below `md` (phones open Calendar instead).
2. **Calendar in panel mode** (`?panel=1`): its phone layout (one day,
   sidebar as a sheet; it already switches below 768 px), without the app
   header; a small top bar with "Open in Calendar" (new tab) and Close
   (asks the parent to close). Everything else is Calendar as is: events,
   editing, invitations, booking pages.
3. **Framing, only from Kutup's own apps**: Calendar's CSP
   `frame-ancestors` lists the Mail and Drive origins (today `'none'`);
   Mail's and Drive's `frame-src` add Calendar's origin.
4. **Sign-in.** The panel is same-site with Calendar, so it opens with
   Calendar's own saved session when there is one. When there is none (first
   use in this browser), the panel asks its parent: it saves a random `state`
   in its sessionStorage (as `requestFork` does) and posts `{ type:
   'kutup-panel-fork', state }` to the parent; Mail or Drive, which already
   holds the same account keys, mints a fork **for Calendar only** with that
   state and sets the iframe to the fork URL; Calendar consumes it as any
   fork (the state must be one it saved: no login CSRF).
   **Server change:** `POST /auth/forks` today accepts only the account
   app's session as the parent; it also accepts Mail's and Drive's, and then
   only for the Calendar client. No new capability: the parent holds the
   keys the child gets. The new session is attached to the **account's**
   session, beside Mail's or Drive's, not under it: sessions stay two levels
   deep, which sign-out, the session list and the PIN rely on (a Calendar
   session under Mail's would have outlived the account's sign-out).
5. **Messages**, origins and the source window checked on both sides:
   `kutup-panel-fork` (child → parent, above), `kutup-panel-close` (child →
   parent), `kutup-panel-theme` (parent → child, light/dark). Nothing else
   crosses: the panel reads and writes through its own session.

## Tests

Unit tests for the message checks; the server's fork rule (live test); a
browser spec: Mail with the panel open, the panel signs in by fork, an
event made in the panel shows in full Calendar; Drive the same with the
saved session.

Browsers share a frame's storage with its own site's only when the page
around it is the same site. On `*.kutup.dev` (and `*.kutup.test`) the apps
are one site, so the panel finds Calendar's saved session; on the test
stack's `*.localhost` every name is its own site, so there the panel always
asks for a fork. Both were run (2026-12-22, spec 247).
