// A booking page as its visitor sees it (docs/plans/calendar-booking-pages.md
// §7, slice 3): the one module that talks to the public booking routes. No
// account takes part: `fetch` without credentials, never the session's
// client (a visitor's page must not touch anything kept on this origin).
// The link's secret is the URL's fragment and never reaches the server; the
// page's text opens with it, and the visitor's request is sealed to the
// owner key the page's sealed content names.

import { bookingAccessProof, openBookingPage, sealBookingRequest, type BookingPageText, type BookingSlot } from '@kutup/crypto/calendar'
import { resolveApiBase } from '@kutup/session/apiBase'
import { refuseBlocked } from '../public/publicClient'

const PROOF_HEADER = 'X-Kutup-Booking-Proof'

/** What `GET /api/v1/calendar/booking/{id}` answers. */
export interface PublicBookingRow {
  content: string
  slotMinutes: number
  timeZone: string
  horizonDays: number
  paused: boolean
}

/** A page opened: its row and its text. */
export interface OpenedBookingPage extends PublicBookingRow {
  text: BookingPageText
}

/** The page is gone, or the link is incomplete (no or a wrong secret: the server can't tell them apart). */
export class BookingNotFound extends Error {
  constructor() {
    super('this booking page does not exist')
    this.name = 'BookingNotFound'
  }
}

/** The server refused a request: `slotTaken`, `slotNotOffered`, `bookingPaused`, `bookingDayLimit`, `openBookingsLimit`, `rateLimited`. */
export class BookingRefused extends Error {
  constructor(readonly code: string) {
    super(`booking refused: ${code}`)
    this.name = 'BookingRefused'
  }
}

function pagePath(pageId: string, rest = ''): string {
  return `/calendar/booking/${encodeURIComponent(pageId)}${rest}`
}

async function proofOf(pageId: string, urlSecret: string): Promise<string> {
  if (!urlSecret) throw new BookingNotFound()
  try {
    return await bookingAccessProof(urlSecret, pageId)
  } catch {
    throw new BookingNotFound()
  }
}

async function call(path: string, proof: string, init?: { method: 'POST'; body: unknown }): Promise<Response> {
  const base = await resolveApiBase()
  const headers: Record<string, string> = { Accept: 'application/json', [PROOF_HEADER]: proof }
  if (init) headers['Content-Type'] = 'application/json'
  const response = await fetch(`${base}${path}`, {
    method: init?.method ?? 'GET',
    credentials: 'omit',
    cache: 'no-store',
    headers,
    body: init ? JSON.stringify(init.body) : undefined,
  })
  await refuseBlocked(response)
  if (response.status === 404 || response.status === 410) throw new BookingNotFound()
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { code?: unknown } | null
    if (typeof body?.code === 'string') throw new BookingRefused(body.code)
    throw new Error(`the server answered ${response.status}`)
  }
  return response
}

export async function openPublicBooking(pageId: string, urlSecret: string): Promise<OpenedBookingPage> {
  const proof = await proofOf(pageId, urlSecret)
  const row = (await (await call(pagePath(pageId), proof)).json()) as PublicBookingRow
  let text: BookingPageText
  try {
    text = await openBookingPage(urlSecret, pageId, row.content)
  } catch {
    // The server served content that does not open under this link: as if gone.
    throw new BookingNotFound()
  }
  return { ...row, text }
}

/** Free slots in `[from, to)` (Unix seconds, up to 42 days). */
export async function loadFreeSlots(pageId: string, urlSecret: string, from: number, to: number): Promise<BookingSlot[]> {
  const proof = await proofOf(pageId, urlSecret)
  const query = new URLSearchParams({ from: String(from), to: String(to) })
  const body = (await (await call(pagePath(pageId, `/slots?${query}`), proof)).json()) as { slots: BookingSlot[] }
  return body.slots
}

/** Asks for `slot`, the visitor's name and email sealed to the page's owner. */
export async function requestBooking(
  pageId: string,
  urlSecret: string,
  page: PublicBookingRow,
  slot: BookingSlot,
  visitor: { name: string; email: string; note: string; timeZone: string },
): Promise<void> {
  const proof = await proofOf(pageId, urlSecret)
  const sealed = await sealBookingRequest(urlSecret, pageId, page.content, { ...visitor, start: slot.start, end: slot.end })
  await call(pagePath(pageId, '/requests'), proof, { method: 'POST', body: { start: slot.start, sealed } })
}
