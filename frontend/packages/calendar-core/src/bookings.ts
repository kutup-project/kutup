import {
  bookingPageUrlSecret,
  createBookingPage,
  openBookingPage,
  openBookingRequest,
  resealBookingPage,
  utcToLocal,
  type BookingPageText,
  type BookingRequest,
  type BookingRules,
  type EventFields,
} from '@kutup/crypto/calendar'
import api from '@kutup/session/client'
import type { Session } from '@kutup/session/store'
import { isAxiosError } from 'axios'
import { calendarAccount, EventRefusedError } from './api'

// Booking pages, the owner's side (docs/plans/calendar-booking-pages.md):
// each page's text sealed under its link's secret, the owner's own copy of
// the secret, and the readable rules the server cuts free slots from.

/** A page as the server keeps it. */
export interface BookingPageRow {
  id: string
  calendarId: string
  content: string
  ownerSecret: string
  rules: BookingRules
  conflictCalendarIds: string[]
  paused: boolean
  /** Why an administrator blocked the page; absent or null while it isn't. */
  blockedReason?: string | null
  openRequests: number
  createdAt: string
  updatedAt: string
}

/** A page as its owner sees it: the row, its text and its link opened. */
export interface BookingPage extends BookingPageRow {
  text: BookingPageText
  /** The link to give out; its fragment never reaches the server. */
  url: string
}

/** What the owner sets on a page. */
export interface BookingPageInput {
  calendarId: string
  text: BookingPageText
  rules: BookingRules
  conflictCalendarIds: string[]
}

export const bookingPagesKey = ['calendar', 'booking-pages'] as const

/** The link a page gives out: `/book/<id>#<secret>` on this Calendar's origin. */
export function bookingUrl(pageId: string, urlSecret: string): string {
  return `${window.location.origin}/book/${encodeURIComponent(pageId)}#${urlSecret}`
}

async function opened(session: Session, row: BookingPageRow): Promise<BookingPage> {
  const owner = await calendarAccount(session)
  const urlSecret = await bookingPageUrlSecret(owner, row.id, row.ownerSecret)
  return { ...row, text: await openBookingPage(urlSecret, row.id, row.content), url: bookingUrl(row.id, urlSecret) }
}

/** The account's pages, newest first, each opened with its own copy of the secret. */
export async function loadBookingPages(session: Session): Promise<BookingPage[]> {
  const { data } = await api.get<BookingPageRow[]>('/calendar/booking-pages')
  return Promise.all(data.map((row) => opened(session, row)))
}

/** A server refusal with its code (`bookingPagesLimit`, `bookingHorizon`, …) and `max` when it has one. */
export class BookingPageRefused extends Error {
  constructor(
    readonly code: string,
    readonly max: number | null,
  ) {
    super(`booking page refused: ${code}`)
    this.name = 'BookingPageRefused'
  }
}

function refusal(error: unknown): never {
  if (isAxiosError(error)) {
    const body = error.response?.data as { code?: unknown; max?: unknown } | undefined
    if (typeof body?.code === 'string') {
      throw new BookingPageRefused(body.code, typeof body.max === 'number' ? body.max : null)
    }
  }
  throw error
}

export async function createBookingPageOn(session: Session, input: BookingPageInput): Promise<BookingPage> {
  const id = crypto.randomUUID()
  const made = await createBookingPage(await calendarAccount(session), id, input.text)
  try {
    const { data } = await api.post<BookingPageRow>('/calendar/booking-pages', {
      id,
      calendarId: input.calendarId,
      accessProof: made.accessProof,
      content: made.sealedContent,
      ownerSecret: made.ownerSecret,
      rules: input.rules,
      conflictCalendarIds: input.conflictCalendarIds,
    })
    return { ...data, text: input.text, url: bookingUrl(id, made.urlSecret) }
  } catch (error) {
    refusal(error)
  }
}

/** Changes a page; the text is sealed again under the same secret, so its link stays. */
export async function changeBookingPage(
  session: Session,
  page: BookingPageRow,
  change: { text?: BookingPageText; rules?: BookingRules; conflictCalendarIds?: string[]; paused?: boolean },
): Promise<BookingPage> {
  const content = change.text ? await resealBookingPage(await calendarAccount(session), page.id, page.ownerSecret, change.text) : undefined
  try {
    const { data } = await api.put<BookingPageRow>(`/calendar/booking-pages/${encodeURIComponent(page.id)}`, {
      content,
      rules: change.rules,
      conflictCalendarIds: change.conflictCalendarIds,
      paused: change.paused,
    })
    return opened(session, data)
  } catch (error) {
    refusal(error)
  }
}

export async function deleteBookingPage(pageId: string): Promise<void> {
  await api.delete(`/calendar/booking-pages/${encodeURIComponent(pageId)}`)
}

// ----- completing bookings (docs/plans/calendar-booking-pages.md §5) -----

/** A request waiting for this account's Kutup, as the server lists it. */
export interface BookingRequestRow {
  id: string
  pageId: string
  start: number
  end: number
  sealed: string
  createdAt: string
}

/** What one pass did with a request. */
export type BookingOutcome =
  | { kind: 'made'; requestId: string; pageId: string; email: string; unsent: boolean }
  | { kind: 'already'; requestId: string }
  | { kind: 'dropped'; requestId: string; why: 'unreadable' | 'noPage' | 'noCalendar' }
  | { kind: 'later'; requestId: string }

/** How one booking becomes an event: `saveInvitedEvent`, given here so the pass can be tested. */
export type MakeBookedEvent = (args: {
  calendarId: string
  fields: EventFields
  attendees: { email: string; name: string | null }[]
  newId: string
}) => Promise<{ unsent: boolean }>

/** An event field's UTC time from Unix seconds (`…Z`, whole seconds). */
function utcOf(seconds: number): string {
  return new Date(seconds * 1000).toISOString().replace('.000Z', 'Z')
}

/**
 * One pass over the account's open requests: each opened with the account
 * key (and checked to name the slot it was posted for), made into an event
 * on its page's calendar with the visitor as attendee (the invitation goes
 * through Mail), then deleted, so its slot is held by the event. The
 * event's id and UID come from the request's, so a pass that made the
 * event but did not delete the request finds it taken (`uidTaken`) next
 * time and only deletes. A request that does not open, or whose page or
 * calendar is gone, is dropped; one that failed for another reason waits
 * for the next pass.
 */
export async function completeBookings(
  session: Session,
  serverDomain: string,
  ownCalendarIds: ReadonlySet<string>,
  make: MakeBookedEvent,
): Promise<BookingOutcome[]> {
  const { data: requests } = await api.get<BookingRequestRow[]>('/calendar/booking-requests')
  if (!requests.length) return []
  const pages = new Map((await loadBookingPages(session)).map((page) => [page.id, page]))
  const owner = await calendarAccount(session)
  const out: BookingOutcome[] = []
  const drop = async (request: BookingRequestRow, why: 'unreadable' | 'noPage' | 'noCalendar') => {
    await api.delete(`/calendar/booking-requests/${encodeURIComponent(request.id)}`)
    out.push({ kind: 'dropped', requestId: request.id, why })
  }
  for (const request of requests) {
    const page = pages.get(request.pageId)
    if (!page) {
      await drop(request, 'noPage')
      continue
    }
    if (!ownCalendarIds.has(page.calendarId)) {
      await drop(request, 'noCalendar')
      continue
    }
    let asked: BookingRequest
    try {
      asked = await openBookingRequest(owner, request.pageId, request.start, request.sealed)
    } catch {
      await drop(request, 'unreadable')
      continue
    }
    if (asked.end !== request.end) {
      await drop(request, 'unreadable')
      continue
    }
    const description = [page.text.description, asked.note ? `${asked.name}: ${asked.note}` : ''].filter(Boolean).join('\n\n')
    const fields: EventFields = {
      uid: `booking-${request.id}@${serverDomain}`,
      dtstamp: utcOf(Math.floor(Date.now() / 1000)),
      created: null,
      // In the page's zone, as the owner set its hours (the invitation
      // names the zone).
      start: { zoned: { local: await utcToLocal(utcOf(request.start), page.rules.timeZone), tzid: page.rules.timeZone } },
      end: { zoned: { local: await utcToLocal(utcOf(request.end), page.rules.timeZone), tzid: page.rules.timeZone } },
      recurrenceId: null,
      rrule: null,
      organizer: null,
      summary: page.text.title,
      description: description || null,
      location: page.text.location || null,
      status: 'confirmed',
      transp: 'opaque',
      comment: null,
    }
    try {
      const made = await make({ calendarId: page.calendarId, fields, attendees: [{ email: asked.email, name: asked.name }], newId: request.id })
      out.push({ kind: 'made', requestId: request.id, pageId: page.id, email: asked.email, unsent: made.unsent })
    } catch (error) {
      if (error instanceof EventRefusedError && (error.code === 'uidTaken' || error.code === 'eventIdTaken')) {
        out.push({ kind: 'already', requestId: request.id })
      } else {
        out.push({ kind: 'later', requestId: request.id })
        continue
      }
    }
    // The event is made. A request that stays is found `already` made by a
    // later pass; its outcome is still said now.
    await api.delete(`/calendar/booking-requests/${encodeURIComponent(request.id)}`).catch(() => {
      out.push({ kind: 'later', requestId: request.id })
    })
  }
  return out
}
