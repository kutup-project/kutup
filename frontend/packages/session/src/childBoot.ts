// Start-up for the apps that get their session from the account app
// (drive., chat.). One function so both apps behave identically.

import { isAxiosError } from 'axios'
import { appUrl, loadAppDirectory } from './apps'
import { consumeFork, hasForkInLocation, pendingForkReturnTo, requestFork, requestForkFromParent, UnrequestedForkError, type ForkChild } from './fork'
import { restoreSession } from './persist'
import { KeyBindingMismatchError } from './profile'

export type ChildBootResult =
  /** Signed in; `next` is where a just-consumed fork asked to go. */
  | { kind: 'ready'; next?: string }
  /** Leaving for the account app; render nothing. */
  | { kind: 'redirecting' }

const ATTEMPTS_KEY = 'kutup.session.forkAttempts'
/** Fork round-trips allowed per tab before showing an error instead of looping. */
const MAX_ATTEMPTS = 2

function attempts(): number {
  return Number(sessionStorage.getItem(ATTEMPTS_KEY) ?? '0')
}

const PANEL_KEY = 'kutup.panel.parent'

/**
 * The Kutup app this page is framed in as a side panel (the Calendar side
 * panel, docs/plans/calendar-side-panel.md), or null. The parent names
 * itself in the frame's URL (`?panel=mail` or `?panel=drive`, kept for this
 * frame's later pages); a message to that app's origin reaches no one if
 * the actual parent is anything else (the browser checks the target
 * origin), and Calendar's `frame-ancestors` lets only Mail and Drive frame
 * it. The account app can't be framed, so a framed app asks its parent for
 * the fork instead.
 */
export function panelParent(): 'mail' | 'drive' | null {
  if (window.parent === window) return null
  const asked = new URLSearchParams(window.location.search).get('panel')
  if (asked === 'mail' || asked === 'drive') sessionStorage.setItem(PANEL_KEY, asked)
  const parent = sessionStorage.getItem(PANEL_KEY)
  return parent === 'mail' || parent === 'drive' ? parent : null
}

function askAccount(app: ForkChild, returnTo?: string): ChildBootResult {
  if (attempts() >= MAX_ATTEMPTS) {
    sessionStorage.removeItem(ATTEMPTS_KEY)
    throw new Error('the sign-in hand-off from the account app keeps failing')
  }
  sessionStorage.setItem(ATTEMPTS_KEY, String(attempts() + 1))
  const parent = app === 'calendar' ? panelParent() : null
  if (parent) requestForkFromParent(app, new URL(appUrl(parent)).origin, returnTo)
  else requestFork(app, returnTo)
  return { kind: 'redirecting' }
}

/**
 * 1. A fork in the URL (`/login#selector=…`) is consumed.
 * 2. Otherwise this origin's encrypted session blob is restored.
 * 3. Otherwise the account app is asked for a fork (and signs in first if
 *    needed).
 *
 * A fork that cannot be redeemed (reloaded link, expired after 60 s) asks for
 * a fresh one; repeated failures throw rather than bounce between origins.
 * A fork this tab never asked for is ignored: the app starts as if it were
 * not there, with this browser's own session or a fresh sign-in.
 * Network failures throw with any stored session intact.
 */
export function bootChildApp(app: ForkChild): Promise<ChildBootResult> {
  // Once per page load: a second start (development's double effects, a
  // re-render) must not find the fork already consumed and ask again.
  booting ??= boot(app).catch((error: unknown) => {
    booting = null
    throw error
  })
  // Where to go is said once: a later caller (a re-rendered Boot) must not
  // send the user back there after they moved on.
  return booting.then((result) => {
    if (result.kind !== 'ready' || !result.next) return result
    if (nextTaken) return { kind: 'ready' }
    nextTaken = true
    return result
  })
}

let nextTaken = false

let booting: Promise<ChildBootResult> | null = null

async function boot(app: ForkChild): Promise<ChildBootResult> {
  if (!hasForkInLocation()) return withoutFork(app)
  await loadAppDirectory()
  // Kept for a retry: the link that was asked for, not this /login page.
  const returnTo = pendingForkReturnTo()
  try {
    const next = await consumeFork()
    sessionStorage.removeItem(ATTEMPTS_KEY)
    return { kind: 'ready', next }
  } catch (error) {
    // Someone else's link: as if it were not there, landing on the home.
    if (error instanceof UnrequestedForkError) return withoutFork(app, '/')
    // The server names another key binding than the keys carry: asking the
    // account app again would get the same answer.
    if (error instanceof KeyBindingMismatchError) throw error
    if (isAxiosError(error) && !error.response) throw error
    return askAccount(app, returnTo)
  }
}

/** This origin's stored session, or else a fork from the account app. */
async function withoutFork(app: ForkChild, next?: string): Promise<ChildBootResult> {
  // The app origins and the stored session are independent: both at once.
  const [, restored] = await Promise.all([loadAppDirectory(), restoreSession()])
  if (restored === 'restored') {
    sessionStorage.removeItem(ATTEMPTS_KEY)
    return next ? { kind: 'ready', next } : { kind: 'ready' }
  }
  return askAccount(app, next)
}

/** Test seam: forget the page load's start. */
export function resetChildBootForTesting(): void {
  booting = null
  nextTaken = false
}
