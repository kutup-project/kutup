import {
  bookingPageUrlSecret,
  createBookingPage,
  openBookingPage,
  resealBookingPage,
  type BookingPageText,
  type BookingRules,
} from '@kutup/crypto/calendar'
import api from '@kutup/session/client'
import type { Session } from '@kutup/session/store'
import { isAxiosError } from 'axios'
import { calendarAccount } from './api'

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
